/**
 * Public HTTP surface for functions (B4 / R1 / R2 / R4).
 *
 * A function owner toggles it on — `isPublic: true` keeps (or mints) a
 * `publicToken`. After that the function is reachable at:
 *
 *   POST /api/v1/public/functions/<publicToken>   { body }
 *
 * - **Auth** — the `publicToken` in the URL *is* the credential, so the route
 *   is `@Public()`: no session, no platform API key. A caller who holds the
 *   token reaches the function; the function verifies the caller's own
 *   `Authorization` token against its OWN auth system.
 * - **CORS (R1)** — the function's own `publicCors` allow-list is emitted on
 *   both the preflight and the answer, so a browser on a third-party site can
 *   call it. This route owns its CORS headers; the platform-wide CORS in
 *   main.ts deliberately skips this path so the two never double up.
 * - **The answer (R2)** — the handler may return a value (200 + JSON body), a
 *   web `Response`, or `{ statusCode, headers, body }`. The route writes the
 *   chosen status + headers back to the caller.
 * - **The event (R4)** — the handler receives `{ body, authorization,
 *   headers, content-type }` plus `bodyBase64` for binary/multipart bodies,
 *   so a function that uploads driver documents gets the raw bytes.
 */
import {
  Controller, Post, Options, Body, Param, Req, Res, HttpCode, HttpStatus,
} from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { Public } from '@/modules/auth/decorators/public.decorator';
import { PrismaService } from '@/prisma/prisma.service';
import { FunctionsService } from '@/modules/functions/functions.service';
import type { Request, Response } from 'express';

@ApiTags('functions-public')
@Controller('public/functions')
export class FunctionsPublicController {
  constructor(
    private prisma: PrismaService,
    private functionsService: FunctionsService,
  ) {}

  /** CORS preflight: answer the browser's OPTIONS with the allow-list. */
  @Options(':token')
  @Public()
  async preflight(
    @Param('token') token: string,
    @Req() req: Request,
    @Res({ passthrough: false }) res: Response,
  ) {
    const func = await this.prisma.function.findFirst({ where: { publicToken: token } });
    if (func && func.isPublic) this.setCorsHeaders(res, req, func.publicCors, true);
    res.status(204).end();
  }

  @Post(':token')
  @Public()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Invoke a public function. Auth = the publicToken in the URL; the caller\'s ' +
      'own Authorization header is passed to the function as event.authorization ' +
      'for the function to verify itself.',
  })
  async invoke(
    @Param('token') token: string,
    @Body() body: unknown,
    @Req() req: Request,
    @Res({ passthrough: false }) res: Response,
  ) {
    const func = await this.prisma.function.findFirst({ where: { publicToken: token } });
    if (!func || !func.isPublic) {
      res.status(HttpStatus.NOT_FOUND).json({ error: 'Function not found' });
      return;
    }

    // This route owns its CORS (R1): the function's own allow-list, not the
    // platform's. Headers are set here; the browser then enforces the result.
    this.setCorsHeaders(res, req, func.publicCors, false);

    const result = await this.functionsService.invokeFunction(
      func.projectId,
      func.id,
      { payload: await this.buildEvent(req, body) },
    );

    // Write the handler's chosen status + headers back (R2). A value the
    // handler returned without a status maps to 200.
    if (result.success && result.ok !== false) {
      const status =
        typeof result.status === 'number' && result.status >= 200 ? result.status : 200;
      this.setResponseHeaders(res, result.headers);
      res.status(status).send(result.body ?? '');
      return;
    }

    // The function errored or timed out. Honour the status it reported (a
    // 5xx it chose), otherwise 502 — the function ran and did not succeed.
    const status =
      typeof result.status === 'number' && result.status >= 400 ? result.status : 502;
    this.setResponseHeaders(res, result.headers);
    res.status(status).json({
      error: result.error ?? 'Function error',
      success: false,
      durationMs: result.durationMs,
    });
  }

  /** Emit the function's `publicCors` allow-list on the response (R1). */
  private setCorsHeaders(res: Response, req: Request, publicCors: string | null, preflight: boolean): void {
    const origin = (req.headers.origin as string) || '';
    const list = (publicCors || '').split(',').map((s) => s.trim()).filter(Boolean);
    const wildcard = list.length === 0 || list.includes('*');

    let allowed: string | null = null;
    if (wildcard) allowed = origin || '*';
    else if (origin && list.includes(origin)) allowed = origin;
    // No allowed origin → no header. The browser blocks the call; that is the
    // intended secure behaviour for an origin the function did not list.
    if (!allowed) return;

    res.setHeader('Access-Control-Allow-Origin', allowed);
    if (allowed !== '*') res.setHeader('Access-Control-Allow-Credentials', 'true');
    // The in-process email bridge (E4) rides its outcome on these headers;
    // a credentialed browser caller must be allowed to read them.
    res.setHeader(
      'Access-Control-Expose-Headers',
      'x-fidscript-email-message-id, x-fidscript-email-status',
    );
    if (preflight) {
      res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
      const requested = req.headers['access-control-request-headers'];
      res.setHeader(
        'Access-Control-Allow-Headers',
        requested ? String(requested) : 'authorization, content-type',
      );
      res.setHeader('Access-Control-Max-Age', '86400');
    }
  }

  /** The handler's own response headers (R2) — safe subset only. */
  private setResponseHeaders(res: Response, headers?: Record<string, string>): void {
    if (!headers) return;
    for (const [key, value] of Object.entries(headers)) {
      const lk = key.toLowerCase();
      // Never let a function overwrite the connection or CORS wiring.
      if (
        lk === 'host' ||
        lk === 'connection' ||
        lk === 'content-length' ||
        lk === 'access-control-allow-origin' ||
        lk === 'access-control-allow-credentials'
      ) {
        continue;
      }
      res.setHeader(key, value);
    }
  }

  /**
   * The event a public handler receives (R4): the parsed or raw body, the
   * caller's own token, a broad set of safe headers, and the content type.
   * Binary and multipart bodies also arrive base64-encoded so nothing is lost.
   */
  private async buildEvent(req: Request, body: unknown): Promise<Record<string, unknown>> {
    const contentType = String(req.headers['content-type'] || '');
    const raw = (req as { rawBody?: Buffer }).rawBody;
    const isJson = /json/i.test(contentType);
    const isText = /text\//i.test(contentType);

    const event: Record<string, unknown> = {
      authorization: String(req.headers.authorization || ''),
      headers: this.publicHeaders(req),
    };
    if (isJson) {
      event.body = body;
    } else if (isText) {
      event.body = raw ? raw.toString('utf8') : typeof body === 'string' ? body : '';
    } else {
      // Binary / multipart / unknown: deliver the exact bytes, losslessly.
      // The global raw parser already stashed the binary types (octet-stream,
      // pdf, image/*) into `rawBody`. Multipart is left to the raw stream
      // (Nest's multer owns it on the upload routes), so this route reads the
      // stream itself rather than racing a parser for the bytes.
      const bytes = raw ?? (await this.readRawBody(req));
      if (bytes.length > 0) event.bodyBase64 = bytes.toString('base64');
      event.body = undefined;
    }
    if (contentType) event['content-type'] = contentType;
    return event;
  }

  /**
   * The request's raw bytes, read off the stream. Only reached for content
   * no global parser claimed (multipart, or a body larger than the limit) —
   * those arrive unconsumed, so the stream is still open here.
   */
  private readRawBody(req: Request): Promise<Buffer> {
    return new Promise((resolve) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', () => resolve(Buffer.alloc(0)));
    });
  }

  /** Headers safe to expose to user code — never cookies or raw auth material. */
  private publicHeaders(req: Request): Record<string, string> {
    const out: Record<string, string> = {};
    const put = (k: string, v: unknown) => {
      if (v != null && v !== '') out[k] = Array.isArray(v) ? v.join(', ') : String(v);
    };
    // Named headers we always surface.
    for (const k of [
      'content-type', 'user-agent', 'origin', 'referer', 'accept',
      'x-forwarded-for', 'x-forwarded-proto',
    ]) {
      put(k, req.headers[k]);
    }
    // A caller's own custom / API headers: any `x-*` and `apikey`/`api-key`,
    // so a function can read the headers it defines (still never cookie/host).
    for (const [k, v] of Object.entries(req.headers)) {
      const lk = k.toLowerCase();
      if (lk.startsWith('x-') || lk === 'apikey' || lk === 'api-key') put(k, v);
    }
    return out;
  }
}
