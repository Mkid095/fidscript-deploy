-- The device link: a terminal waiting to be handed a key.
--
-- "identity"."device_links" — a short-lived link a `fidscript link` command
-- opens in the browser. A signed-in person approves it with a permission
-- choice (all of it, or a set of scopes); the approval mints a revocable
-- API key through the ordinary key service, and this row is where the
-- waiting terminal collects it, exactly once.
--
-- No foreign key to users: a link can be minted for an email whose account
-- the platform only learns about at approval time (or never, if the person
-- does not exist), so the email column is the whole of the reference.
CREATE TABLE IF NOT EXISTS "identity"."device_links" (
  "id" TEXT NOT NULL,
  "email" VARCHAR(255) NOT NULL,
  "link_key" VARCHAR(64) NOT NULL,
  "scopes" JSON NOT NULL DEFAULT '[]',
  "status" VARCHAR(16) NOT NULL DEFAULT 'PENDING',
  "user_id" VARCHAR(64),
  "key_id" VARCHAR(64),
  -- The minted key's one-shot plaintext, encrypted at rest. Delivered to
  -- the waiting terminal exactly once, then wiped from the row.
  "key_enc" TEXT,
  "redeemed_at" TIMESTAMPTZ,
  "expires_at" TIMESTAMPTZ NOT NULL,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT "device_links_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "device_links_link_key_unique" UNIQUE ("link_key")
);

CREATE INDEX "device_links_email_idx" ON "identity"."device_links" ("email");
CREATE INDEX "device_links_status_idx" ON "identity"."device_links" ("status");
