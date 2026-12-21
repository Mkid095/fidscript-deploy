-- Where the image went, in the platform's own words: a SUCCESS row that
-- never stored its durable image must be distinguishable from one that did.
--   pushed   — the image reached the registry; it survives a daemon prune
--   skipped  — no registry is installed; the image is local-only, by design
--   failed   — a registry is reachable but the push did not complete
ALTER TABLE projects.releases ADD COLUMN IF NOT EXISTS "registry_push_status" TEXT;
ALTER TABLE projects.releases ADD COLUMN IF NOT EXISTS "registry_push_tag" TEXT;
ALTER TABLE projects.releases ADD COLUMN IF NOT EXISTS "registry_push_reason" TEXT;
