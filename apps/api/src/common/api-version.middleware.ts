import type { NextFunction, Request, Response } from 'express';

/**
 * Every API response carries the version of the API it came from, so a
 * client whose routes have moved can say "update the CLI" instead of
 * guessing from a bare 404.
 *
 * A plain Express middleware, not a Nest interceptor: interceptors only
 * run on the handler pipeline, and the guard stack (which is where a
 * project-id fragment 404s) throws before the pipeline ever starts. A
 * middleware set on the raw response reaches every path — a guard 404, a
 * handler 404, and the success case alike.
 */
export function apiVersionMiddleware(
  apiVersion: string,
  buildStamp: string,
): (req: Request, res: Response, next: NextFunction) => void {
  return (req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Api-Version', apiVersion);
    res.setHeader('X-Api-Build', buildStamp);
    next();
  };
}
