-- Cron jobs: attach custom HTTP method + headers to the http action.
-- A scheduler trigger against a public function URL previously arrived with
-- no Authorization, so the only proof-of-origin was the opaque URL token.
-- `http_method` (defaults to POST when null) and `http_headers` (an
-- { key, value }[] merged over the built-in headers) let a job pin a bearer
-- / CRON_SECRET so the target can tell the real scheduler from an impostor.
-- Both are additive and nullable; existing jobs are untouched.
ALTER TABLE "scheduler"."cron_jobs"
  ADD COLUMN IF NOT EXISTS "http_method" VARCHAR(10),
  ADD COLUMN IF NOT EXISTS "http_headers" JSONB;
