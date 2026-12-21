import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  Logger,
  PayloadTooLargeException,
} from '@nestjs/common';
import type { Request, Response } from 'express';

/**
 * The 413 a too-large body earns is the least useful error on the platform:
 * it names neither the limit it met nor the way under it. This filter turns
 * it into a line an operator can act on — the limit, in the words it was set
 * in and in bytes — and the two moves out of it: shrink the body, or split
 * it.
 *
 * It is a catch-all on purpose. A body that runs past the limit dies in the
 * body parser itself, and what reaches the filter chain is the parser's own
 * error (an http-errors object with .status = 413), NOT the framework's
 * PayloadTooLargeException — a filter that only catches the framework's type
 * never sees it. So this one catches everything, handles the too-large shape
 * itself, hands every other HttpException to its delegate (the version
 * filter, unchanged), and answers a plain unknown error in the framework's
 * own shape, so nothing else changes.
 */
@Catch()
export class BodyLimitExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(BodyLimitExceptionFilter.name);

  constructor(
    private readonly limit: string,
    private readonly delegate: ExceptionFilter,
  ) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    if (this.isTooLarge(exception)) {
      const response = host.switchToHttp().getResponse<Response>();
      const bytes = this.limitInBytes();
      this.logger.warn(
        `Body over the ${this.limit} limit — answered 413 with the limit named`,
      );
      response.status(413).json({
        statusCode: 413,
        message: `request entity too large — the body limit is ${this.limit}${
          bytes ? ` (${bytes} bytes)` : ''
        }`,
        error: 'PayloadTooLargeException',
        hint: 'shrink the body or split it: for a function deploy, minify the bundle (the CLI minifies --dir by default) or drop the heaviest import; the limit is the operator’s BODY_PARSER_LIMIT',
      });
      return;
    }

    // Every other HttpException is the delegate’s to answer — the version
    // filter, exactly as if this one were not here.
    if (exception instanceof HttpException) {
      this.delegate.catch(exception, host);
      return;
    }

    // A plain unknown error: the framework’s own answer shape, so a failure
    // that is not a body limit reads the same as before this filter existed.
    const response = host.switchToHttp().getResponse<Response>();
    const rawStatus = Number(
      (exception as { statusCode?: unknown; status?: unknown })?.statusCode ??
        (exception as { status?: unknown })?.status,
    );
    // A real HTTP status on the error is honored (the framework’s own
    // behaviour for http-errors); anything else is the plain 500.
    const status =
      Number.isInteger(rawStatus) && rawStatus >= 400 && rawStatus < 600 ? rawStatus : 500;
    this.logger.error(
      `Uncaught: ${(exception as Error)?.message ?? String(exception)}`,
      (exception as Error)?.stack,
    );
    response.status(status).json({
      statusCode: status,
      message:
        status === 500
          ? 'Internal server error'
          : ((exception as Error)?.message ?? 'Internal server error'),
    });
  }

  private isTooLarge(exception: unknown): boolean {
    if (exception instanceof PayloadTooLargeException) return true;
    const err = exception as { type?: unknown; status?: unknown; statusCode?: unknown };
    return (
      err?.type === 'entity.too.large' ||
      err?.status === 413 ||
      err?.statusCode === 413
    );
  }

  private limitInBytes(): number {
    const m = /^(\d+)\s*(b|kb|mb|gb)$/i.exec(this.limit.trim());
    if (!m) return 0;
    const value = parseInt(m[1], 10);
    const unit = m[2].toUpperCase();
    const factor =
      unit === 'B' ? 1 : unit === 'KB' ? 1024 : unit === 'MB' ? 1024 * 1024 : 1024 * 1024 * 1024;
    return value * factor;
  }
}
