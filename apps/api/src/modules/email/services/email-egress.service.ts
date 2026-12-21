/**
 * Egress service — the operator surface for the platform's outbound mail hand-off.
 *
 * Outbound mail does NOT go to an external relay: it is submitted to the
 * platform's own Stalwart SMTP-submission listener (STALWART_SMTP_HOST:465)
 * using a single submission credential (SMTP_SUBMISSION_USER /
 * SMTP_SUBMISSION_PASS, falling back to the mounted admin-token file). Stalwart
 * then delivers direct to the internet. When that credential drifts from the
 * live Stalwart account, every send dies at SMTP AUTH with `535 5.7.8` and the
 * message goes QUEUED → 5 retries → DEAD — silently, with a misleading
 * "PROVIDER_ERROR". This service makes that failure observable and recoverable:
 *
 *   - egressHealth() — run the same SMTP AUTH handshake the delivery worker
 *     will, and report whether the submission credential actually authenticates
 *     right now, and which source it came from. A 535 here == the queue is
 *     dead; this is the check you run before and after any credential change.
 *   - retryDead(projectId) — after the credential is fixed, re-enqueue the
 *     project's DEAD outbound messages so they actually deliver. Only messages
 *     that can be re-sent verbatim (no outbound attachments — those are not
 *     persisted in a re-sendable form) are re-queued; the rest are reported so
 *     nothing is silently dropped or altered.
 */
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '@/prisma/prisma.service';
import { EmailSendQueueService, EmailSendJob } from '@/modules/email/services/queue/email-send-queue.service';

export interface EgressHealth {
  ok: boolean;
  /** The submission principal Stalwart's listener will authenticate as. */
  user: string;
  /** Where the password came from (env vs mounted token file). */
  passwordSource: string;
  host: string;
  port: number;
  /** Present when the handshake succeeded (the server's 235 line). */
  verification?: string;
  /** Present when it failed — the SMTP error, e.g. `535 5.7.8 …`. */
  error?: string;
  checkedAt: string;
}

@Injectable()
export class EgressService {
  private readonly logger = new Logger(EgressService.name);

  constructor(
    private prisma: PrismaService,
    private sendQueue: EmailSendQueueService,
    private config: ConfigService,
  ) {}

  /**
   * The same credential resolution the delivery worker uses, exposed so the
   * health check tests EXACTLY what the worker will present. Keep the two in
   * step: if you change the worker's fallback chain, change it here too.
   */
  private resolveCredential(): { user: string; pass: string; source: string } {
    const user = this.config.get<string>('SMTP_SUBMISSION_USER', 'admin');
    const tokenFile = this.config.get<string>('STALWART_ADMIN_TOKEN_FILE', '/run/secrets/stalwart_admin_token');
    let pass = this.config.get<string>('SMTP_SUBMISSION_PASS', '');
    let source = 'env SMTP_SUBMISSION_PASS';
    if (!pass) {
      try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const fs = require('fs') as typeof import('fs');
        pass = fs.readFileSync(tokenFile, 'utf8').trim();
        source = `file ${tokenFile}`;
      } catch {
        pass = this.config.get<string>('STALWART_ADMIN_TOKEN', '');
        source = 'env STALWART_ADMIN_TOKEN (last-resort fallback)';
      }
    }
    return { user, pass, source };
  }

  /**
   * Run a live SMTP AUTH handshake against the Stalwart submission listener
   * with the credential the worker will use. `ok` is true only if the server
   * accepted the login (235). This is the single source of truth for "is the
   * outbound hand-off actually working right now?"
   */
  async egressHealth(): Promise<EgressHealth> {
    const { user, pass, source } = this.resolveCredential();
    const host = this.config.get<string>('STALWART_SMTP_HOST', 'fidscript_stalwart');
    const port = Number(this.config.get<string>('STALWART_SMTP_PORT', '465'));
    const { createStalwartTransport } = await import('@/modules/email/common/stalwart-transport');
    let transport: Awaited<ReturnType<typeof createStalwartTransport>> | null = null;
    try {
      transport = await createStalwartTransport({ host, port, user, pass });
      const verification = await transport.verify();
      return {
        ok: true,
        user,
        passwordSource: source,
        host,
        port,
        verification: String(verification ?? 'OK'),
        checkedAt: new Date().toISOString(),
      };
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      this.logger.warn(`egressHealth: submission credential rejected: ${error}`);
      return { ok: false, user, passwordSource: source, host, port, error, checkedAt: new Date().toISOString() };
    } finally {
      try {
        await (transport as { close?: () => Promise<void> } | null)?.close?.();
      } catch {
        /* transport may not have been built if create/verify threw early */
      }
    }
  }

  /**
   * Re-enqueue this project's DEAD outbound messages so a corrected egress
   * credential actually delivers them.
   *
   * Safety: a message is only re-queued when it can be re-sent verbatim — i.e.
   * it has no outbound attachments (attachment bytes are not persisted in a
   * re-sendable form, and re-sending without them would alter the message).
   * Messages with attachments are returned in `skipped` so the operator knows
   * exactly what was NOT re-queued; nothing is silently dropped.
   */
  async retryDead(projectId: string): Promise<{
    retried: number;
    messageIds: string[];
    skipped: Array<{ messageId: string; attachments: number }>;
  }> {
    const dead = await (this.prisma as any).emailMessage.findMany({
      where: { projectId, status: 'DEAD' },
    });
    const retriedIds: string[] = [];
    const skipped: Array<{ messageId: string; attachments: number }> = [];
    const returnPath = this.config.get<string>('EMAIL_RETURN_PATH') || undefined;

    for (const m of dead) {
      const outboundAttachments = await (this.prisma as any).emailAttachment.count({
        where: { messageId: m.id, direction: 'outbound' },
      });
      if (outboundAttachments > 0) {
        skipped.push({ messageId: m.id, attachments: outboundAttachments });
        continue;
      }
      const job: EmailSendJob = {
        messageId: m.id,
        projectId,
        from: m.from,
        to: m.to,
        subject: m.subject,
        text: m.textBody ?? undefined,
        html: m.htmlBody ?? undefined,
        ...(returnPath ? { returnPath } : {}),
        attempt: 1,
      };
      await (this.prisma as any).emailMessage.update({
        where: { id: m.id },
        data: { status: 'QUEUED', retryCount: 0, error: null, nextRetryAt: null, failureType: 'NONE' } as never,
      });
      await this.sendQueue.enqueue(job);
      retriedIds.push(m.id);
    }

    this.logger.log(
      `egress.retryDead project=${projectId} retried=${retriedIds.length} skipped(with attachments)=${skipped.length}`,
    );
    return { retried: retriedIds.length, messageIds: retriedIds, skipped };
  }
}
