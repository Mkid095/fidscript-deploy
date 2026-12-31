# Credential Inventory & Rotation Runbook

**Assumption:** rotate per the exposure analysis below. Correction (19:40):
the **dashboard** has *no* mounts and *no* docker.sock, so its backdoor
cannot directly read the API env/secrets. Secrets are reachable **from the
API container** (which binds `/var/run/docker.sock` + `/run/secrets`), from
any **host-level access**, and via the **registry admin basic-auth on the
host FS**. Because the attacker controlled the image/build chain and a host
vector is not yet excluded (see 01, open question 3), rotate the full set
below; it is bounded and recoverable.

**Execute rotation from a TRUSTED environment** (a clean laptop), not from
this VPS. Update values here in the platform's secret store, then redeploy.

## Rotation list

| # | Credential | Where it lives | Action | Notes |
|---|-----------|----------------|--------|-------|
| 1 | `POSTGRES_PASSWORD` / `db_admin_password` | compose `.env`, `secrets/postgres_password.txt`, pgbouncer userlist | Rotate | Must re-sync `pgbouncer_userlist.txt` (regenerated from `pg_shadow`) and restart `fidscript_pgbouncer` — else stale-DNS/auth failure (known failure mode) |
| 2 | `REDIS_PASSWORD` | compose `.env`, `secrets/redis_password.txt` | Rotate | Restart redis + any clients |
| 3 | `JWT_SECRET` | `secrets/jwt_secret.txt` | **Rotate w/ session transition** | Invalidates all sessions/cookies/API keys — plan a maintenance window; users re-login |
| 4 | `ENCRYPTION_KEY` | `secrets/encryption_key.txt` | **Special — key versioning first** | Rotating naively makes existing customer data (env-var values, ek_ email keys, …) undecryptable. Establish re-encryption/key-versioning (keep old key for decrypt, encrypt new data with new key) BEFORE swapping |
| 5 | `STALWART_ADMIN_TOKEN` + `stalwart_credentials` | `secrets/stalwart_admin_token.txt` | Rotate | Also re-issue JMAP recovery admin |
| 6 | `stalwart_submission_password` / `SMTP_SUBMISSION_USER` | `secrets/stalwart_submission_password.txt` | Rotate | SMTP submission creds |
| 7 | `stalwart_webhook_secret` | `secrets/stalwart_webhook_secret.txt` | Rotate | Webhook HMAC |
| 8 | `cf_api_token` (`CLOUDFLARE_API_TOKEN`) | `secrets/cf_api_token.txt` | **Revoke + replace in CF dashboard** | API token |
| 9 | `app_runtime_registry_password` (+htpasswd) | `secrets/app_runtime_registry_password*` | Revoke + replace | Also the `admin` basic-auth in `/home/ken/.docker/config.json` for `172.24.0.11:5000` |
| 10 | `instant_superuser_token` | `secrets/instant_superuser_token.txt` | Rotate | |
| 11 | `webmail_sso_secret` | `secrets/webmail_sso_secret.txt` | Rotate | SSO HMAC |
| 12 | `evolution_api_key` | `secrets/evolution_api_key.txt` | Rotate | WhatsApp |
| 13 | `observability_grafana_password` | `secrets/observability_grafana_password.txt` | Rotate | |
| 14 | `MINIO_ACCESS_KEY` / `MINIO_SECRET_KEY` | compose `.env` | Rotate | Object storage |
| 15 | `REGISTRY_USERDB` accounts | registry user db | Revoke + re-mint | |
| 16 | `rakazo@0d53b1352a53` SSH key | `/home/ken/.ssh/authorized_keys` | **Remove** (stale user) | Keep `kennedy-vps-mount` + verify `local-ubuntu-vps` |
| 17 | Backup creds (instantdb backup cron, `fidscript-backup-daily`) | cron + backup store | Rotate | |

## Order of operations (corrected 19:45 — do NOT leave new secrets on a
potentially-compromised host; install them into a trusted/clean env first)

1. Prepare a trusted admin workstation (clean OS, no shared creds).
2. Preserve forensic evidence; finalize the exposed-credential list (above).
3. Prepare the clean replacement host (see `06`), OR a trusted staging host.
4. Build + verify the clean application images (digest-pinned) — see 05's gate.
5. **From the trusted workstation**, generate/rotate #1–15, #17; revoke
   #8, #9, #15, #16 at their issuing systems (Cloudflare, registry, Telegram…).
6. Install the new secrets into the **trusted/clean environment** only.
7. Recreate services there; verify connectivity + that **old values are
   rejected** (prove revocation).
8. **ENCRYPTION_KEY (#4) last**, only after the key-versioning/re-encryption
   path is in place; keep the old key's decrypt capability until all
   dependent data is migrated and verified.

## Formal outstanding-risk register (if you defer any rotation)

| Item | Risk if unrotated | Owner | Due |
|---|---|---|---|
| ENCRYPTION_KEY | Customer data decryptable by attacker | — | — |
| JWT_SECRET | Session/api-key forgery | — | — |
| DB + registry | Direct data exfil / supply-chain push | — | — |
