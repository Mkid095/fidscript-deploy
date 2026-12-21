-- Email auto-integration: the platform's own auto-provisioned project key.
-- A project that links a domain gets a default email API key minted for it, so
-- transactional codes send on the project's own domain (via the self-hosted
-- mail server) and the install/setup system can read the key back later.
--
-- `is_default` marks the auto key; `key_cipher` holds its AES-256-GCM
-- ciphertext (under the platform ENCRYPTION_KEY) so the key is retrievable
-- instead of a show-once secret. Both are additive and defaulted — existing
-- hand-made keys are untouched. Applied at container boot.

ALTER TABLE email.api_keys ADD COLUMN IF NOT EXISTS "is_default" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE email.api_keys ADD COLUMN IF NOT EXISTS "key_cipher" TEXT;
