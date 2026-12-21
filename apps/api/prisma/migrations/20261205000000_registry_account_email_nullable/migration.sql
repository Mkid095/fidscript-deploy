-- The registry account signs in as a username with a password; the email
-- is a notice recipient, not a credential.
--
-- The registry (a Verdaccio speaking the npm couchdb user protocol) signs
-- in on the username — the email is not part of the credential at all.
-- The account row kept the email NOT NULL because the platform used it as
-- the seed of the generated username, so every connection had to name an
-- email to exist. A registry user with no known email (the owner signed
-- in as `mkid095` with a password, no address attached) could not be
-- connected at all. The column goes nullable: an empty email simply means
-- "no notice recipient on the account row", and the connection's own
-- notice recipient stands in for it, the way it always could.

ALTER TABLE "infrastructure"."registry_accounts"
  ALTER COLUMN "email" DROP NOT NULL;
