import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
} from '@nestjs/common';
import type { Request, Response } from 'express';

/**
 * The mismatch half of the version coupling: when a client said what major
 * it targets (`X-Client-Version`) and the call came back a 4xx, the answer
 * carries `X-Api-Version-Mismatch` — so "route not found" reads as "the API
 * moved past your client; update it" instead of a silent 404.
 *
 * It only adds a header, then hands the exception to the framework's own
 * filter, so the response body is formatted exactly as before. It reaches
 * the guard-thrown 404s too — which is the exact failure shape this exists
 * for.
 */
@Catch(HttpException)
export class ApiVersionExceptionFilter implements ExceptionFilter {
  constructor(private readonly apiVersion: string) {}

  catch(exception: HttpException, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    const request = host.switchToHttp().getRequest<Request>();
    const status = exception.getStatus();
    const clientVersion = request.headers['x-client-version'] as
      | string
      | undefined;
    const clientMajor = clientVersion ? clientVersion.split('.')[0] : undefined;
    if (
      status >= 400 &&
      status < 500 &&
      clientMajor &&
      clientMajor !== this.apiVersion
    ) {
      // HTTP header values must be ASCII: a non-Latin character in the
      // value throws on send, which the unhandled-rejection handler turns
      // into a process exit.
      response.setHeader(
        'X-Api-Version-Mismatch',
        `client major ${clientMajor} != api major ${this.apiVersion} - the route this call hit has moved; update the client`,
      );
    }
    // The body is what the framework's own filter writes: an HttpException
    // carries its response shape, and Nest's default format is
    // { statusCode, message, error }. Writing it here — instead of chaining
    // to a BaseExceptionFilter (which needs injected options the global
    // registration does not hand a filter) — keeps the body identical while
    // keeping this filter the one that owns the response.
    const body = exception.getResponse() as
      | string
      | Record<string, unknown>;
    if (typeof body === 'string') {
      response.status(status).json({
        statusCode: status,
        message: body,
        error: exception.name,
      });
    } else {
      response.status(status).json(body);
    }
  }
}
