-- Deployment queue hardening: the execution lease, classified failures,
-- retry attempts, and the in-build cancel flag. Additive and defaulted —
-- no existing row changes meaning; applied at container boot.

ALTER TABLE projects.deployments ADD COLUMN IF NOT EXISTS "failure_class" VARCHAR(30);
ALTER TABLE projects.deployments ADD COLUMN IF NOT EXISTS "attempt" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE projects.deployments ADD COLUMN IF NOT EXISTS "cancel_requested_at" TIMESTAMPTZ;

ALTER TABLE projects.project_settings ADD COLUMN IF NOT EXISTS "lane_lease_until" TIMESTAMPTZ;
ALTER TABLE projects.project_settings ADD COLUMN IF NOT EXISTS "lane_driver" VARCHAR(32);
