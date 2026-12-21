import { NestFactory } from '@nestjs/core';
import { ConsoleLogger, Logger, ValidationPipe } from '@nestjs/common';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import type { Request, Response, NextFunction } from 'express';
import * as express from 'express';
import cors from 'cors';
import { AppModule } from './app.module';
import { API_PREFIX } from './common/api-prefix';
import { RedisIoAdapter } from './adapters/redis-io.adapter';
import { apiVersionMiddleware } from './common/api-version.middleware';
import { ApiVersionExceptionFilter } from './common/api-version.exception-filter';
import { BodyLimitExceptionFilter } from './common/body-limit.exception-filter';

// Nest's default logger emits DEBUG and VERBOSE lines too. Under steady
// background cycles (the 8s email-sync poll) that floods stdout and disk,
// so production log volume is gated by LOG_LEVEL (default 'log'):
//   LOG_LEVEL=error|warn|log|debug|verbose
class LevelGatedLogger extends ConsoleLogger {
  constructor(private readonly threshold: number) { super(); }
  // Nest ranks: error/warn=1, log=2, debug=3, verbose=4.
  debug(message: unknown, ...optionalParams: unknown[]): void {
    if (this.threshold >= 3) super.debug(message, ...optionalParams);
  }
  verbose(message: unknown, ...optionalParams: unknown[]): void {
    if (this.threshold >= 4) super.verbose(message, ...optionalParams);
  }
}
const LOG_LEVELS: Record<string, number> = { error: 1, warn: 1, log: 2, debug: 3, verbose: 4 };
const logLevel = (process.env.LOG_LEVEL ?? 'log').toLowerCase();
Logger.overrideLogger(new LevelGatedLogger(LOG_LEVELS[logLevel] ?? LOG_LEVELS.log));

// Fix MaxListenersExceededWarning: the Node.js default is 10. Socket.IO clients
// that reconnect (e.g. behind a proxy with short timeouts) add new listeners each
// time. Set a reasonable global ceiling before any modules load.
import { EventEmitter } from 'events';
EventEmitter.defaultMaxListeners = 30;

process.on('unhandledRejection', (reason, promise) => {
  console.error('[FATAL] unhandledRejection:', reason);
});

process.on('uncaughtException', (err) => {
  console.error('[FATAL] uncaughtException:', err);
  process.exit(1);
});

async function bootstrap() {
  // Fail fast on missing critical environment variables
  const requiredEnvVars = [
    'DATABASE_URL',
    'DIRECT_URL',
    'JWT_SECRET',
    'ENCRYPTION_KEY',
  ];
  const missing = requiredEnvVars.filter((key) => !process.env[key]);
  if (missing.length > 0) {
    console.error(`[FATAL] Missing required environment variables: ${missing.join(', ')}`);
    process.exit(1);
  }

  // `rawBody` stashes the raw bytes Stalwart signed. The webhook signature is
  // an HMAC over the request body as it arrived; re-serializing the parsed
  // JSON changes the bytes, so a correctly signed webhook would not match.
  //
  // Nest's built-in parser runs at a fixed 100kb limit, which caps function
  // code, request bodies and responses well below what real workloads need
  // (a bundled function is ~1MB, a driver document is larger still). So the
  // body parsers are registered here, at a raised limit, with a `verify`
  // hook that stashes `req.rawBody` — the bytes, not the re-serialized JSON.
  // Every parser is content-type gated, so only the one that matches a given
  // request consumes it; the rest pass through untouched.
  const BODY_LIMIT = process.env.BODY_PARSER_LIMIT ?? '10mb';
  const stashRaw = (req: Request, _res: Response, buf: Buffer) => {
    (req as { rawBody?: Buffer }).rawBody = buf;
  };
  const app = await NestFactory.create(AppModule, { bodyParser: false });
  app.use(express.json({ limit: BODY_LIMIT, verify: stashRaw }));
  app.use(express.urlencoded({ limit: BODY_LIMIT, extended: true, verify: stashRaw }));
  // text/plain reaches the body as a string (a function may send non-JSON).
  app.use(express.text({ limit: BODY_LIMIT, verify: stashRaw }));
  // Binary reaches the body as raw bytes; `req.rawBody` holds the exact
  // bytes, so a function can base64 them losslessly.
  //
  // multipart/* is deliberately NOT here: a file upload (the BIMI logo, a
  // driver document) is multipart/form-data, and Nest's multer FileInterceptor
  // parses it off the raw stream. A global raw parser that also claimed
  // `multipart/*` drained the stream first, so multer met an already-ended
  // body and every upload failed with "Multipart: Unexpected end of form".
  // The functions' public route — the only caller that wants raw multipart
  // bytes — reads its own stream instead (see FunctionsPublicController).
  app.use(
    express.raw({
      limit: BODY_LIMIT,
      type: ['application/octet-stream', 'application/pdf', 'image/*'],
      verify: stashRaw,
    }),
  );

  // Serve the one-line installer at the root so `curl …/install.sh` works
  // outside the api/v1 prefix. It is the GUIDED one — the script at the
  // repository root that asks for the domain, the admin account and the
  // Cloudflare token. It is mounted into the container separately from
  // installer/scripts/ (see docker-compose.yml), so the URL a customer is
  // given does what the README promises.
  const { createReadStream, existsSync } = await import('node:fs');
  const INSTALL_SH = process.env.INSTALL_SCRIPT_PATH ?? '/usr/local/share/fidscript/install.sh';
  if (existsSync(INSTALL_SH)) {
    app.use('/install.sh', (_req: Request, res: Response) => {
      res.setHeader('Content-Type', 'application/x-sh');
      res.setHeader('Content-Disposition', 'attachment; filename="install.sh"');
      createReadStream(INSTALL_SH).pipe(res);
    });
  }

  app.setGlobalPrefix(API_PREFIX, {
    exclude: ['metrics'],
  });

  // Every answer carries the version of the API it came from, so a client
  // whose routes have moved can say "update the CLI" instead of guessing.
  //
  // A middleware on the raw response (not a Nest interceptor): a guard
  // 404 throws before the handler pipeline an interceptor would ride on,
  // and that is exactly the failure this header exists to explain. The
  // exception filter adds the mismatch header on 4xx when the client named
  // the major it targets; the response body stays the framework's own.
  if (!process.env.API_BUILD_STAMP) {
    process.env.API_BUILD_STAMP = new Date().toISOString();
  }
  const apiVersion = process.env.API_VERSION ?? '1';
  const buildStamp = process.env.API_BUILD_STAMP;
  app.use(apiVersionMiddleware(apiVersion, buildStamp));
  // The version filter owns the version-mismatch header on 4xx. The body
  // limit filter is a catch-all that sits ahead of it: it turns the 413 a
  // too-large body earns into the limit + the way under it, and hands every
  // other HttpException straight back to the version filter, unchanged.
  const versionFilter = new ApiVersionExceptionFilter(apiVersion);
  app.useGlobalFilters(versionFilter);
  app.useGlobalFilters(new BodyLimitExceptionFilter(BODY_LIMIT, versionFilter));

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    }),
  );

  // CORS — allow a comma-separated list of origins (e.g.
  // "https://deploy.fidscript.com,https://app.deploy.fidscript.com") so the
  // dashboard works whether it's served at the root domain or the app.
  // alias. Falls back to '*' if unset (dev only). '*' is incompatible with
  // credentials, so when CORS_ORIGIN is '*' we explicitly disable credentials.
  //
  // The public-functions surface is EXCLUDED from this platform-wide CORS:
  // each function carries its own `publicCors` allow-list, and that route
  // emits its own headers. Letting the global middleware also answer a
  // preflight on that path would emit a second Access-Control-Allow-Origin
  // and the browser would reject the response outright.
  const corsOriginRaw = process.env.CORS_ORIGIN?.trim();
  const corsOrigin = corsOriginRaw && corsOriginRaw !== '*'
    ? corsOriginRaw.split(',').map((o) => o.trim()).filter(Boolean)
    : '*';
  const corsCredentials = corsOrigin !== '*';
  // req.path always carries the leading slash; API_PREFIX does not —
  // without this, the check never matches and the global middleware
  // answers the public-function preflights itself (E1: no
  // Access-Control-Allow-Origin on OPTIONS).
  const publicFunctionsPath = `/${API_PREFIX}/public/functions`;
  const globalCors = cors({ origin: corsOrigin, credentials: corsCredentials });
  // The public-functions route owns its CORS per-function (its publicCors
  // allow-list), so bypass the platform-wide CORS on that path; two owners
  // emitting Access-Control-Allow-Origin would make the browser reject it.
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.path.startsWith(publicFunctionsPath)) return next();
    return globalCors(req, res, next);
  });

  const config = new DocumentBuilder()
    .setTitle('FIDScript Deploy API')
    .setDescription('Platform API for FIDScript Deploy')
    .setVersion('1.0')
    .addBearerAuth()
    .build();

  const document = SwaggerModule.createDocument(app, config);
  SwaggerModule.setup('docs', app, document);

  const port = process.env.API_PORT || 3001;

  // Phase 13: Socket.IO Redis adapter (multi-instance broadcasts + restart-safe
  // presence). Must be set before listen(); best-effort — falls back to a
  // single-instance gateway if Redis is unavailable, never blocks bootstrap.
  const redisAdapter = new RedisIoAdapter(app, process.env.REDIS_URL);
  await redisAdapter.connectToRedis();
  app.useWebSocketAdapter(redisAdapter);

  // Graceful shutdown: allow in-flight requests to complete before exiting
  app.enableShutdownHooks();

  console.log('[bootstrap] Before listen()');
  try {
    const server = await app.listen(port);
    console.log('[bootstrap] listen() returned - FIDScript API running on port', port);
  } catch (err) {
    console.error('[bootstrap] listen() threw:', err);
    process.exit(1);
  }
}
bootstrap();
