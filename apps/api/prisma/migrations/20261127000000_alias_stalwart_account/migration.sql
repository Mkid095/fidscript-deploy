-- EmailAlias: the Stalwart Group account that makes the alias address
-- accepted by the mail server. Without it, mail to the local part bounces
-- as an unknown user no matter what the platform DB says.
ALTER TABLE "email"."aliases"
  ADD COLUMN "stalwart_account_id" VARCHAR(255);
