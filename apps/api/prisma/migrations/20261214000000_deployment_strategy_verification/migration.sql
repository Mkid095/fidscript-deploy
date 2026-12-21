-- Blue-green deployments: how a project's versions replace each other,
-- and the verification gates around a traffic flip.
--
-- Every column is defaulted so existing projects keep the current behavior
-- (recreate: new container starts, old one is torn down) until their owner
-- switches strategy. Nothing about the running container changes on apply.

-- How this project's versions replace each other in production:
--   recreate   — the existing hard cut (downtime expected)
--   blue_green — the candidate runs unrouted alongside production, is
--                verified in isolation, then traffic flips to it while the
--                predecessor is drained and kept for the rollback window
ALTER TABLE projects.build_configs ADD COLUMN IF NOT EXISTS "strategy" TEXT NOT NULL DEFAULT 'recreate';

-- The expand-phase command: runs inside the CANDIDATE before the health
-- gate (expand-and-contract: add, never drop). A failure blocks the
-- promotion — production is untouched — and rolling back the application
-- NEVER rolls this back.
ALTER TABLE projects.build_configs ADD COLUMN IF NOT EXISTS "migrate_command" VARCHAR(500);
-- The optional smoke test: a command run inside the candidate after it is
-- healthy. A failure blocks the promotion with its output on the timeline.
ALTER TABLE projects.build_configs ADD COLUMN IF NOT EXISTS "verify_command" VARCHAR(500);

-- Promote as soon as verification passes. Off = the verified candidate
-- holds at "awaiting promotion" for a person's button.
ALTER TABLE projects.build_configs ADD COLUMN IF NOT EXISTS "auto_promote" BOOLEAN NOT NULL DEFAULT true;
-- How long in-flight connections on the drained predecessor get to finish.
ALTER TABLE projects.build_configs ADD COLUMN IF NOT EXISTS "drain_seconds" INTEGER NOT NULL DEFAULT 30;
-- How long the drained predecessor's container AND image are retained for
-- a fast rollback: inside the window a rollback is `docker start` of the
-- stopped container, after it the GC re-deploys the stored image instead.
ALTER TABLE projects.build_configs ADD COLUMN IF NOT EXISTS "rollback_window_minutes" INTEGER NOT NULL DEFAULT 30;

-- After a blue-green promotion, watch the new version and roll back
-- automatically when it breaks: the watch window, the 5xx share that
-- counts as broken, and the minimum request count a verdict needs.
ALTER TABLE projects.build_configs ADD COLUMN IF NOT EXISTS "auto_rollback" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE projects.build_configs ADD COLUMN IF NOT EXISTS "verification_window_seconds" INTEGER NOT NULL DEFAULT 600;
ALTER TABLE projects.build_configs ADD COLUMN IF NOT EXISTS "verification_error_rate_pct" DOUBLE PRECISION NOT NULL DEFAULT 10;
ALTER TABLE projects.build_configs ADD COLUMN IF NOT EXISTS "verification_min_samples" INTEGER NOT NULL DEFAULT 20;

-- What host resource pressure does to a queued candidate: wait (hold and
-- retry on the next tick) or fail (record the reason).
ALTER TABLE projects.build_configs ADD COLUMN IF NOT EXISTS "resource_guard" TEXT NOT NULL DEFAULT 'wait';

-- When a deployment's container was drained to make room for its
-- successor: the GC keeps the stopped container and its image until the
-- project's rollback window from this timestamp expires. Null = the
-- container was never retired (torn down, still live, or a rebuild).
ALTER TABLE projects.deployments ADD COLUMN IF NOT EXISTS "retired_at" TIMESTAMPTZ;
