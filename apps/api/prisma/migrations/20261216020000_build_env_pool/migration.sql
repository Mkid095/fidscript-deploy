-- The build-time env pool (C1): variables the BUILD step can see, so a
-- bundler (Vite VITE_*, Next NEXT_PUBLIC_*) inlines them into the shipped
-- artifact. The runtime pool (env_vars) reaches the container via
-- `docker run -e` and is invisible to the build — this table closes that
-- gap. Same encryption and member rules as env_vars; the shape is
-- intentionally identical.
CREATE TABLE IF NOT EXISTS projects.build_env_vars (
    id         TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    key        VARCHAR(255) NOT NULL,
    value      TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (project_id, key),
    FOREIGN KEY (project_id) REFERENCES projects.projects (id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS build_env_vars_project_id_idx ON projects.build_env_vars (project_id);

-- Build-time observability (C6): which env-var NAMES a build actually
-- received, so `deployments get` can confirm VITE_* inlining without
-- disassembling the bundle. Names only — values never land on the row.
ALTER TABLE projects.deployments ADD COLUMN IF NOT EXISTS build_env_keys TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE projects.deployments ADD COLUMN IF NOT EXISTS runtime_env_keys TEXT[] NOT NULL DEFAULT '{}';
