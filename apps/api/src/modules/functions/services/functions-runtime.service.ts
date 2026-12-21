import { Injectable, NotFoundException } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { PrismaService } from '@/prisma/prisma.service';
import { InstantAppConfigService } from '@/modules/instant/services/instant-app-config.service';
import { EventService } from '@/modules/events/event.service';
import { EmailMessageService } from '@/modules/email/services/message.service';
import { SendEmailDto } from '@/modules/email/dto/send-email.dto';
import { SandboxedRunnerService } from './sandboxed-runner.service';
import { FunctionsCrudService } from './functions-crud.service';
import { NodeJsRuntime } from '@/modules/functions/runtimes/nodejs.runtime';
import { PythonRuntime } from '@/modules/functions/runtimes/python.runtime';
import { DeployFunctionDto, InvokeFunctionDto } from '@/modules/functions/dto/index';
import * as fs from 'fs/promises';
import * as path from 'path';

@Injectable()
export class FunctionsRuntimeService {
  private readonly functionsPath: string;

  constructor(
    private prisma: PrismaService,
    private eventService: EventService,
    private sandbox: SandboxedRunnerService,
    private nodeRuntime: NodeJsRuntime,
    private pythonRuntime: PythonRuntime,
    private instantConfig: InstantAppConfigService,
    private crud: FunctionsCrudService,
    private moduleRef: ModuleRef,
  ) {
    this.functionsPath = process.env.FUNCTIONS_PATH ?? '/tmp/functions';
  }

  async deployFunction(projectId: string, functionId: string, dto: DeployFunctionDto) {
    const func = await this.prisma.function.findFirst({ where: { id: functionId, projectId } });
    if (!func) throw new NotFoundException('Function not found');

    const functionDir = path.join(this.functionsPath, projectId, functionId);
    await fs.mkdir(functionDir, { recursive: true });

    const ext = func.runtime === 'nodejs' ? 'js' : func.runtime === 'python' ? 'py' : 'txt';
    await fs.writeFile(path.join(functionDir, `handler.${ext}`), dto.code, { mode: 0o444 });

    // Validate syntax
    const runtime = func.runtime === 'nodejs' ? this.nodeRuntime : this.pythonRuntime;
    if (!runtime.validateCode(dto.code)) {
      throw new NotFoundException(`Invalid ${func.runtime} code`);
    }

    const version = dto.version || `${Date.now()}`;

    // Save versioned snapshot (readable but not the active handler)
    await fs.writeFile(path.join(functionDir, `handler.v${version}.${ext}`), dto.code, { mode: 0o444 });

    await this.prisma.function.update({
      where: { id: functionId },
      data: { currentVersion: version, status: 'deployed' },
    });

    await this.eventService.emit('function.deployed', projectId, { functionId, version });
    return { deployed: true, version };
  }

  async invokeFunction(projectId: string, functionId: string, dto: InvokeFunctionDto) {
    // The runtime needs the function's REAL variables — they are the
    // credentials it calls with. They are stored encrypted, so they are
    // decrypted here and here only.
    const func = await this.crud.getFunctionWithSecrets(projectId, functionId);

    const functionDir = path.join(this.functionsPath, projectId, functionId);
    const payload = typeof dto.payload === 'string' ? dto.payload : JSON.stringify(dto.payload ?? {});

    // The function's own env vars — decrypted, for the sandbox only.
    const envVars = { ...((func.envVars as Record<string, string>) ?? {}) };

    // Link the function to the project's data plane. A function is part of
    // the application, so it reaches the application's Instant app the same
    // way a deployed container does — under the names Instant's own SDK
    // reads. A variable the function has set itself is left alone.
    const instantEnv = await this.instantConfig.environmentFor(projectId);
    if (instantEnv) {
      for (const [key, value] of Object.entries(instantEnv)) {
        if (!(key in envVars)) envVars[key] = value;
      }
    }

    // The function's own code on the volume. A missing handler is the
    // wipe/re-migration case (E5): name it, don't 500 with a raw ENOENT.
    const handlerPath = path.join(functionDir, `handler.${func.runtime === 'nodejs' ? 'js' : 'py'}`);
    let code: string;
    try {
      code = await fs.readFile(handlerPath, 'utf8');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new NotFoundException(
        `Function ${func.name} has no deployed handler on the platform (${handlerPath}: ${msg}). ` +
          `Re-deploy it: 'fidscript functions deploy ${func.name} --file <code>'.`,
      );
    }

    const result = await this.sandbox.run({
      code,
      runtime: func.runtime as 'nodejs' | 'python',
      entryPoint: func.entryPoint || 'handler',
      payload,
      envVars,
      memoryMb: func.memoryMb,
      timeoutSeconds: func.timeoutSeconds,
    });

    // E4 (in-process email bridge): a handler that answered successfully may
    // have asked the platform to send mail as part of its answer. No sandbox
    // network is involved — this runs right here, in the API process.
    if (result.success && result.ok !== false) {
      await this.deliverEmailSideEffect(projectId, result);
    }

    await this.prisma.functionLog.create({
      data: {
        functionId,
        version: func.currentVersion || 'unknown',
        status: result.success ? 'success' : 'error',
        durationMs: result.durationMs,
        memoryUsedMb: Math.round(result.durationMs / 1000), // placeholder
        requestPayload: payload,
        responseOutput: result.output,
        errorMessage: result.error,
      },
    });

    await this.eventService.emit(result.success ? 'function.invoked' : 'function.error', projectId, {
      functionId, success: result.success,
    });

    return result;
  }

  /**
   * E4 option 1 — the in-process email bridge (AutoXMove round 8/9).
   *
   * A handler may ask the platform to send mail as part of its answer,
   * without any sandbox network (the round-6 blocker):
   *
   *   return { ok: true, email: { to, subject, text | html,
   *                                from?, fromAliasId?, replyTo? } };
   *
   * The runner sends it through the project's own SMTP path and reports
   * back in the SAME answer, three ways (browser callers need the
   * headers, API callers can read the body):
   *   - `emailResult` merged into a JSON object body (or the re-serialized
   *     JSON string body), and consumed out of the body so the request
   *     itself is never echoed back;
   *   - `x-fidscript-email-message-id` / `x-fidscript-email-status`
   *     response headers (the public route exposes them via CORS);
   *   - the run log row, which keeps the envelope.
   *
   * `fromAliasId` resolves to the alias's `localPart@domain` — the sender
   * identity the customer's template flow sets — so a function never has
   * to know the address. `providerMessageId` is the platform message id:
   * the same id the email-webhook dispatcher later reports on
   * bounced/delivered events, which is what the customer's
   * email_delivery_logs audit and handle-email-bounce match on.
   *
   * A failed send never fails the function: the run stays 200 and
   * `emailResult.status` is 'failed' with the reason — the customer's
   * audit decides what to do with it.
   */
  private async deliverEmailSideEffect(
    projectId: string,
    result: import('@/modules/functions/runtimes/runtime.interface').InvocationResult,
  ): Promise<void> {
    // The envelope body is either the value the handler returned (object)
    // or, when the handler stringified it, a JSON string. Find the `email`
    // request in whichever shape it arrived in.
    let bodyObj: Record<string, unknown> | null = null;
    let bodyWasString = false;
    if (result.body !== null && result.body !== undefined && typeof result.body === 'object' && !Array.isArray(result.body)) {
      bodyObj = result.body as Record<string, unknown>;
    } else if (typeof result.body === 'string' && result.body.trim().startsWith('{')) {
      try {
        const parsed: unknown = JSON.parse(result.body);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          bodyObj = parsed as Record<string, unknown>;
          bodyWasString = true;
        }
      } catch {
        return; // not JSON — nothing to attach to
      }
    }
    if (!bodyObj || bodyObj.email === undefined) return;

    const request = (bodyObj.email ?? {}) as Record<string, unknown>;
    delete bodyObj.email; // consume it — the request is not response data

    const resultOut: Record<string, unknown> = {
      requested: {
        to: request.to ?? [],
        from: request.from ?? request.fromAliasId ?? null,
        subject: request.subject ?? '',
      },
      status: 'failed',
      messages: [] as Array<Record<string, unknown>>,
    };

    const writeBack = (messageId: string | undefined, status: string, error?: string) => {
      const out: Record<string, unknown> = { ...resultOut, status, messageId: messageId ?? null, providerMessageId: messageId ?? null };
      if (error) out.error = error;
      bodyObj.emailResult = out;
      result.headers = { ...(result.headers ?? {}) };
      if (messageId) result.headers['x-fidscript-email-message-id'] = messageId;
      result.headers['x-fidscript-email-status'] = status;
      if (bodyWasString) result.body = JSON.stringify(bodyObj);
    };

    try {
      const recipients = this.emailRecipientsOf(request);
      if (!recipients.length) {
        writeBack(undefined, 'rejected', 'email.to is required (string or string[])');
        return;
      }
      if (!request.text && !request.html) {
        writeBack(undefined, 'rejected', 'email needs at least one of text/html');
        return;
      }

      // from: an alias id wins (the customer's template flow), then a raw
      // address, then the send path's own default for the project.
      let from: string | undefined = typeof request.from === 'string' ? request.from : undefined;
      if (typeof request.fromAliasId === 'string' && request.fromAliasId) {
        const alias = await this.resolveAliasFrom(projectId, request.fromAliasId);
        if (alias.error) {
          writeBack(undefined, 'rejected', alias.error);
          return;
        }
        from = alias.address;
      }
      // The audit shows the SENDER the mail actually went out under, not
      // the raw alias id the handler named.
      resultOut.requested = {
        ...((resultOut.requested ?? {}) as Record<string, unknown>),
        from: from ?? null,
      };

      const messageService = this.moduleRef.get(EmailMessageService, { strict: false });
      const messages: Array<Record<string, unknown>> = [];
      for (const to of recipients) {
        const sendDto = Object.assign(new SendEmailDto(), {
          to,
          from,
          subject: typeof request.subject === 'string' ? request.subject : '',
          text: typeof request.text === 'string' ? request.text : undefined,
          html: typeof request.html === 'string' ? request.html : undefined,
          replyTo: typeof request.replyTo === 'string' ? request.replyTo : undefined,
        });
        const sent = await messageService.sendEmail(projectId, sendDto);
        messages.push({
          to,
          messageId: sent.messageId,
          providerMessageId: sent.messageId,
          status: sent.status ?? 'QUEUED',
        });
      }
      resultOut.messages = messages;
      writeBack(messages[0]?.messageId as string | undefined, 'queued');
    } catch (err) {
      writeBack(undefined, 'failed', String((err as Error)?.message ?? err));
    }
  }

  /** Flatten `to`/`cc`/`bcc` into the recipient list, de-duplicated. */
  private emailRecipientsOf(request: Record<string, unknown>): string[] {
    const parts: unknown[] = [
      request.to,
      ...(Array.isArray(request.cc) ? request.cc : request.cc ? [request.cc] : []),
      ...(Array.isArray(request.bcc) ? request.bcc : request.bcc ? [request.bcc] : []),
    ];
    const out = new Set<string>();
    for (const p of parts) {
      if (typeof p === 'string' && p.trim()) out.add(p.trim().toLowerCase());
      else if (Array.isArray(p)) {
        for (const x of p) if (typeof x === 'string' && x.trim()) out.add(x.trim().toLowerCase());
      }
    }
    return [...out];
  }

  /** Resolve an EmailAlias to its sender address, proving it belongs to the project. */
  private async resolveAliasFrom(projectId: string, fromAliasId: string): Promise<{ address: string; error?: string }> {
    const alias = await this.prisma.emailAlias.findFirst({ where: { id: fromAliasId, isActive: true } });
    if (!alias) return { address: '', error: `email alias ${fromAliasId} not found or inactive` };
    const domain = await this.prisma.emailDomain.findFirst({ where: { id: alias.domainId, projectId } });
    if (!domain) return { address: '', error: `email alias ${fromAliasId} belongs to a different project` };
    return { address: `${alias.localPart}@${domain.domain}` };
  }
}
