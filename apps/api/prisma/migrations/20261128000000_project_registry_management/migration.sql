-- Project-level package-registry management: the registry accounts the
-- platform manages (generated or connected), a project's connection to an
-- account, the packages a project explicitly chose to use, the notices it
-- was told about, and the cached catalogue the watcher diffs against.
-- Plus the mailbox authentication-verification timestamp.

CREATE TYPE "public"."RegistryAccountSource" AS ENUM ('GENERATED', 'CONNECTED');

CREATE TABLE IF NOT EXISTS "infrastructure"."registry_accounts" (
  "id" TEXT NOT NULL,
  "name" VARCHAR(255) NOT NULL,
  "email" VARCHAR(255) NOT NULL,
  "source" "public"."RegistryAccountSource" NOT NULL DEFAULT 'GENERATED',
  -- The registry credential, encrypted with the platform's key: the
  -- generated registry password (GENERATED) or the owner's password
  -- (CONNECTED). Never read back into an API response in the clear.
  "credential_enc" TEXT NOT NULL,
  -- The last time the credentials actually opened the registry account.
  "verified_at" TIMESTAMPTZ,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "registry_accounts_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "registry_accounts_name_key"
  ON "infrastructure"."registry_accounts"("name");

CREATE TYPE "public"."RegistryConnectionState" AS ENUM (
  'NOT_CONNECTED', 'VERIFYING', 'VERIFIED', 'UNREACHABLE',
  'CATALOG_SYNCED', 'DEGRADED', 'DISCONNECTED'
);

CREATE TYPE "public"."RegistryUpdatePolicy" AS ENUM ('MANUAL', 'NOTIFY', 'AUTO_COMPAT');

CREATE TABLE IF NOT EXISTS "projects"."project_registry_connections" (
  "id" TEXT NOT NULL,
  "project_id" TEXT NOT NULL,
  "registry_account_id" TEXT NOT NULL,
  -- The registry's public address: what a build and a machine talk to.
  "registry_url" VARCHAR(255) NOT NULL,
  -- Default NOTIFY: detect, tell the owner, change nothing. Nothing in
  -- this column ever triggers a production deployment by itself.
  "update_policy" "public"."RegistryUpdatePolicy" NOT NULL DEFAULT 'NOTIFY',
  -- Where the account's update notices are emailed.
  "notify_email" VARCHAR(255),
  "state" "public"."RegistryConnectionState" NOT NULL DEFAULT 'NOT_CONNECTED',
  "last_verified_at" TIMESTAMPTZ,
  "last_catalogue_sync_at" TIMESTAMPTZ,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "project_registry_connections_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "project_registry_connections_project_id_registry_account_id_key"
  ON "projects"."project_registry_connections"("project_id", "registry_account_id");

ALTER TABLE "projects"."project_registry_connections"
  ADD CONSTRAINT "project_registry_connections_project_id_fkey"
  FOREIGN KEY ("project_id") REFERENCES "projects"."projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "projects"."project_registry_connections"
  ADD CONSTRAINT "project_registry_connections_registry_account_id_fkey"
  FOREIGN KEY ("registry_account_id") REFERENCES "infrastructure"."registry_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TYPE "public"."PackageSyncState" AS ENUM (
  'UP_TO_DATE', 'UPDATE_AVAILABLE', 'APPROVAL_REQUIRED',
  'INSTALLING', 'SYNCHRONIZED', 'FAILED'
);

CREATE TABLE IF NOT EXISTS "projects"."project_package_assignments" (
  "id" TEXT NOT NULL,
  "project_id" TEXT NOT NULL,
  -- Which account's catalogue it was assigned from; null for open scopes.
  "registry_account_id" TEXT,
  "package_name" VARCHAR(300) NOT NULL,
  "package_scope" VARCHAR(128),
  -- The range the project wants (e.g. ^0.1.0); absent means latest.
  "desired_version_range" VARCHAR(128),
  -- What the build last merged, and what the registry offers now.
  "installed_version" VARCHAR(128),
  "latest_version" VARCHAR(128),
  "sync_state" "public"."PackageSyncState" NOT NULL DEFAULT 'UP_TO_DATE',
  "last_error" TEXT,
  "last_synced_at" TIMESTAMPTZ,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "project_package_assignments_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "project_package_assignments_project_id_package_name_key"
  ON "projects"."project_package_assignments"("project_id", "package_name");

ALTER TABLE "projects"."project_package_assignments"
  ADD CONSTRAINT "project_package_assignments_project_id_fkey"
  FOREIGN KEY ("project_id") REFERENCES "projects"."projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TYPE "public"."PackageNoticeKind" AS ENUM ('NEW_PACKAGE', 'NEW_VERSION');

CREATE TYPE "public"."PackageNoticeState" AS ENUM ('PENDING', 'DISMISSED', 'APPLIED', 'IGNORED');

CREATE TABLE IF NOT EXISTS "projects"."package_notices" (
  "id" TEXT NOT NULL,
  "project_id" TEXT NOT NULL,
  "registry_account_id" TEXT,
  "package_name" VARCHAR(300) NOT NULL,
  "kind" "public"."PackageNoticeKind" NOT NULL,
  -- For NEW_VERSION: the new version. One notice per (project, package,
  -- kind, version) — the key that keeps the alerts from piling up.
  "version" VARCHAR(128),
  "state" "public"."PackageNoticeState" NOT NULL DEFAULT 'PENDING',
  "detail" JSONB NOT NULL DEFAULT '{}',
  "actor_id" VARCHAR(36),
  "acted_at" TIMESTAMPTZ,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "package_notices_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "package_notices_project_id_package_name_kind_version_key"
  ON "projects"."package_notices"("project_id", "package_name", "kind", "version");

ALTER TABLE "projects"."package_notices"
  ADD CONSTRAINT "package_notices_project_id_fkey"
  FOREIGN KEY ("project_id") REFERENCES "projects"."projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The cached catalogue the registry watcher diffs: new names, new latest
-- versions. Ownership is a platform fact, not a registry one — Verdaccio
-- records no per-package publisher.
CREATE TABLE IF NOT EXISTS "infrastructure"."registry_package_snapshots" (
  "id" TEXT NOT NULL,
  "package_name" VARCHAR(300) NOT NULL,
  "scope" VARCHAR(128),
  "latest_version" VARCHAR(128),
  "published_at" TIMESTAMPTZ,
  "description" VARCHAR(500),
  "last_checked_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "registry_package_snapshots_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "registry_package_snapshots_package_name_key"
  ON "infrastructure"."registry_package_snapshots"("package_name");

-- EmailMailbox: when the mailbox last proved it can authenticate with its
-- password (the login test against Stalwart after create or reset). A
-- created mailbox without this is provisioned, not verified.
ALTER TABLE "email"."mailboxes"
  ADD COLUMN "auth_verified_at" TIMESTAMPTZ;
