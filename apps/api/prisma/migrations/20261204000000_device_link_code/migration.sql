-- The device code: the terminal's face of the device link.
--
-- "fidscript login" opens a code (the Vercel-style path: no API URL, no
-- email — the account is who signs in on the approval screen). The code is
-- what the person types; the linkKey is what the machine polls with. This
-- migration adds the code to the existing identity.device_links table and
-- the device's own account of itself, shown back on the approval screen.
--
-- user_code is nullable because the dashboard-opened links (flk_… only)
-- predate it; UNIQUE lets the lookup be a single-key query either way.
-- device_info is the requesting machine: os, arch, hostname, CLI version
-- and the IP the server saw. It is shown, not trusted — the platform's
-- read of the request is the one that matters.

ALTER TABLE "identity"."device_links"
  ADD COLUMN "user_code" VARCHAR(24),
  ADD COLUMN "device_info" JSON NOT NULL DEFAULT '{}';

CREATE UNIQUE INDEX "device_links_user_code_key"
  ON "identity"."device_links" ("user_code")
  WHERE "user_code" IS NOT NULL;
