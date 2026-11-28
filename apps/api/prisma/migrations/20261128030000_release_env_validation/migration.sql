-- Release: the environment check's redacted report — the requirements, the
-- errors, the warnings, and the commit + config revision it ran against,
-- so any historical result traces to the exact configuration it validated.
--
-- No variable values survive into the column: the validator keeps them in
-- its own snapshot for conflict detection, and nothing value-shaped
-- reaches the report, the log, or the row.
ALTER TABLE "projects"."releases" ADD COLUMN IF NOT EXISTS "env_validation" JSONB;
