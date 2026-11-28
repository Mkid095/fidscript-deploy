-- BuildConfig: the environment gate, and the operator's own manifest.
--
-- "env_gate" says what a missing required variable may do to a deployment:
-- 'fail' stops the build, naming the variable; 'warn' proceeds and says so
-- in the log; 'off' turns off the auto-discovered enforcement only — the
-- operator's own manifest still binds, and the Docker engine's invariants
-- never change. New projects get NULL, which the runner resolves to
-- 'fail'.
--
-- "env_requirements" is a manifest of keys with a required flag and a
-- stage: names and metadata only. The variables' values live in the
-- (encrypted) project environment, never here.
ALTER TABLE "projects"."build_configs" ADD COLUMN IF NOT EXISTS "env_gate" VARCHAR(10);
ALTER TABLE "projects"."build_configs" ADD COLUMN IF NOT EXISTS "env_requirements" JSONB;

-- Existing rows keep their working behavior: auto-discovered enforcement
-- was not part of their contract, so they start at 'off' rather than
-- failing a healthy deployment on a guess. Rows still NULL after this
-- line are projects created from now on, and those gate at 'fail'.
UPDATE "projects"."build_configs" SET "env_gate" = 'off' WHERE "env_gate" IS NULL;
