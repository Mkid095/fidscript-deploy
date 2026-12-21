// Phase 16 — consolidated SDK error types

export class FidscriptError extends Error {
  constructor(
    message: string,
    public readonly statusCode?: number,
    public readonly code?: string,
  ) {
    super(message);
    this.name = 'FidscriptError';
  }
}

export class AuthError extends FidscriptError {
  constructor(message: string, statusCode = 401) {
    super(message, statusCode, 'AUTH_ERROR');
    this.name = 'AuthError';
  }
}

export class NotFoundError extends FidscriptError {
  /**
   * @param resource the URL the request hit
   * @param serverMessage what the server answered, when it said anything —
   *   the cause (a truncated id, a route that moved, a key the project may
   *   not reach) lives here, not in the status line.
   */
  constructor(resource: string, serverMessage?: string) {
    super(
      serverMessage
        ? `Resource '${resource}' not found — ${serverMessage}`
        : `Resource '${resource}' not found`,
      404,
      'NOT_FOUND',
    );
    this.name = 'NotFoundError';
  }
}

export class ValidationError extends FidscriptError {
  constructor(message: string) {
    super(message, 422, 'VALIDATION_ERROR');
    this.name = 'ValidationError';
  }
}

export class RateLimitError extends FidscriptError {
  constructor(retryAfterMs?: number) {
    super('Rate limit exceeded', 429, 'RATE_LIMIT');
    this.name = 'RateLimitError';
    this.retryAfterMs = retryAfterMs;
  }
  retryAfterMs?: number;
}
