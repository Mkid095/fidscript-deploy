-- Centralized DNS engine + self-hosted webmail activation.
--
-- 1. "projects"."dns_change_log" — append-only, record-level history of every
--    DNS change the engine makes. One row per record per operation; the
--    before/after payloads make each change reversible and auditable.
--
-- 2. "email"."email_activation_runs" — one run of the webmail activation
--    workflow per email domain. A persisted state machine that survives page
--    refresh, browser close and API/worker restart; the in-flight state lives
--    here, the settled end-state stays on email.domains.status.
--
-- 3. "email"."mailboxes"."purpose" — distinguishes a person's mailbox ('user')
--    from the system test mailbox the activation wizard provisions
--    ('verification'), so cleanup can find and remove the latter without
--    touching user mailboxes.

CREATE TABLE IF NOT EXISTS "projects"."dns_change_log" (
    "id" TEXT NOT NULL,
    "project_id" VARCHAR(36) NOT NULL,
    "domain_id" TEXT,
    "service" VARCHAR(30) NOT NULL,
    "operation" VARCHAR(12) NOT NULL,
    "record_type" VARCHAR(10) NOT NULL,
    "record_name" VARCHAR(255) NOT NULL,
    "before" JSONB,
    "after" JSONB,
    "provider_record_id" VARCHAR(255),
    "result" VARCHAR(10) NOT NULL DEFAULT 'success',
    "error" TEXT,
    "initiated_by" VARCHAR(255),
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "dns_change_log_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "dns_change_log_project_id_created_at_idx" ON "projects"."dns_change_log" ("project_id", "created_at");
CREATE INDEX IF NOT EXISTS "dns_change_log_domain_id_created_at_idx" ON "projects"."dns_change_log" ("domain_id", "created_at");
CREATE INDEX IF NOT EXISTS "dns_change_log_service_created_at_idx" ON "projects"."dns_change_log" ("service", "created_at");

CREATE TABLE IF NOT EXISTS "email"."email_activation_runs" (
    "id" TEXT NOT NULL,
    "domain_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "state" VARCHAR(30) NOT NULL,
    "last_step" VARCHAR(40),
    "resources" JSONB NOT NULL DEFAULT '{}',
    "last_error" TEXT,
    "next_check_at" TIMESTAMPTZ,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "target_user_email" VARCHAR(255),
    "delivery_status" VARCHAR(20),
    "delivered_at" TIMESTAMPTZ,
    "started_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,
    CONSTRAINT "email_activation_runs_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "email_activation_runs_domain_id_state_key" ON "email"."email_activation_runs" ("domain_id", "state");
CREATE INDEX IF NOT EXISTS "email_activation_runs_project_id_state_idx" ON "email"."email_activation_runs" ("project_id", "state");
CREATE INDEX IF NOT EXISTS "email_activation_runs_state_next_check_at_idx" ON "email"."email_activation_runs" ("state", "next_check_at");

ALTER TABLE "email"."email_activation_runs" ADD COLUMN IF NOT EXISTS "started_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP;
DO $$
BEGIN
    ALTER TABLE "email"."email_activation_runs"
        ADD CONSTRAINT "email_activation_runs_domain_id_fkey"
        FOREIGN KEY ("domain_id") REFERENCES "email"."domains"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
    ALTER TABLE "email"."email_activation_runs"
        ADD CONSTRAINT "email_activation_runs_project_id_fkey"
        FOREIGN KEY ("project_id") REFERENCES "projects"."projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
    WHEN duplicate_object THEN NULL;
END $$;

-- The system verification mailbox, marked so teardown can find it and never
-- so a user mailbox can be mistaken for it (or vice-versa).
ALTER TABLE "email"."mailboxes" ADD COLUMN IF NOT EXISTS "purpose" VARCHAR(20) NOT NULL DEFAULT 'user';
