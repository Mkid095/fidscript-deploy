-- The queue's own vocabulary: a deployment waiting for the lane is QUEUED,
-- an out-dated commit that never builds is SUPERSEDED, and a deployment a
-- person stopped is CANCELLED. BLOCKED is reserved for a real restriction
-- (deleted project, refused config), never for "another one is running".
ALTER TYPE "DeploymentStatus" ADD VALUE IF NOT EXISTS 'SUPERSEDED';
ALTER TYPE "DeploymentStatus" ADD VALUE IF NOT EXISTS 'CANCELLED';

-- Why it is in the state it is in, from the system's own records —
-- a row that cannot explain itself says so in the UI instead of "—"
-- every time.
ALTER TABLE projects.deployments ADD COLUMN IF NOT EXISTS "failure_reason" TEXT;
ALTER TABLE projects.deployments ADD COLUMN IF NOT EXISTS "trigger_source" TEXT;
ALTER TABLE projects.deployments ADD COLUMN IF NOT EXISTS "superseded_by" TEXT;
ALTER TABLE projects.deployments ADD COLUMN IF NOT EXISTS "retried_from" TEXT;
-- The stage a deployment was last in: the runner writes it on every
-- transition, so a crash mid-build still says where it died.
ALTER TABLE projects.deployments ADD COLUMN IF NOT EXISTS "stage" TEXT;
-- Every stage transition, in order: [{ stage, at }] — the timeline a person
-- reads. The runner appends; the UI never guesses when a stage began.
ALTER TABLE projects.deployments ADD COLUMN IF NOT EXISTS "stage_log" JSONB;


-- Past waiting rows were recorded as BLOCKED. They were queue entries, not
-- restrictions: the lane was busy, that is all. They become QUEUED so the
-- queue's own waker can move them; a genuine restriction still says BLOCKED.
UPDATE projects.deployments SET status = 'QUEUED' WHERE status = 'BLOCKED';
-- Every stage transition, in order: [{ stage, at }] — the timeline a person
-- reads. The runner appends; the UI never guesses when a stage began.
ALTER TABLE projects.deployments ADD COLUMN IF NOT EXISTS "stage_log" JSONB;
