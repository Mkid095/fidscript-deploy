-- EmailDomain: brand identity — the DMARC policy the zone publishes, and
-- the BIMI logo (object key + its public URL) that inboxes may display.
ALTER TABLE "email"."domains"
  ADD COLUMN "dmarc_policy" VARCHAR(16),
  ADD COLUMN "bimi_logo_key" VARCHAR(512),
  ADD COLUMN "bimi_logo_url" VARCHAR(512);
