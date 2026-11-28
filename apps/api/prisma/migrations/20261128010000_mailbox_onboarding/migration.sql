-- EmailMailbox: the account holder's personal email (where the onboarding
-- instructions go) and when that onboarding was last delivered.
ALTER TABLE "email"."mailboxes"
  ADD COLUMN "personal_email" VARCHAR(255),
  ADD COLUMN "onboarding_sent_at" TIMESTAMPTZ;
