# Credential Rotation Runbook — 2026-12-21

Both credentials below were committed in plaintext to the **public** repo
(`Mkid095/fidscript-deploy`, now scrubbed in P0-5, commit `47c1517`). Being
public means: **treat both as stolen.** This runbook is the exact, reversible
rotation. Read top-to-bottom; each step lists its verify + rollback.

## What leaked, and what actually needs rotating

| # | Credential | Leaked value | Live value on host | Urgency |
|---|---|---|---|---|
| 1 | Stalwart JMAP admin (`STALWART_JMAP_USER`/`_PASSWORD`) + recovery admin | the old shared platform-admin password (literal withheld — it was public, now rotated) | same (`/opt/.env` line 2, `secrets/stalwart_admin_token(.txt)`, `secrets/stalwart_credentials.txt`) | **HIGH** — shared by Stalwart admin, console admin, Grafana admin, SMTP. One password, four consumers. |
| 2 | Evolution/WhatsApp `AUTHENTICATION_API_KEY` | example carried `94977bc1…` | **live key is `746b…fd38`** (the `platform-api` / `platform-postgres` containers) — a *different* value | LOW — the *public* value (`9497…`) is **stale**: the live key was already rotated once. The live key was never committed. Confirm-dead the public one; live-key rotation is optional hygiene. |

Key finding: **credential #2 needs no urgent action** — the value that went
public is not the one the running services use. Credential **#1 is the real
exposure** and is the one this runbook focuses on.

## Credential #1 — the shared Stalwart/platform admin password

### 1.1 Where it lives (all must move together or one consumer breaks)
- `/opt/fidscript-deploy/installer/docker/.env` → `STALWART_JMAP_PASSWORD`
- `/opt/fidscript-deploy/installer/docker/secrets/stalwart_admin_token` + `.txt`
  (the 11-byte password, mounted read-only into `fidscript_stalwart` at
  `/run/secrets/stalwart_admin_token`)
- `/opt/fidscript-deploy/installer/docker/secrets/stalwart_credentials.txt`
  (the admin identity, mounted at `/run/secrets/stalwart_credentials`)
- The API's **secrets table** row `STALWART_JMAP_PASSWORD` (highest-priority
  source — `stalwart-email.provider.ts` reads secret table → env → file, in
  that order). **If the table row isn't updated too, the API keeps using the
  old value even after .env is changed.**
- Stalwart's own store (`fidscript_stalwart` volume, RocksDB) — the admin
  account's actual password hash.

### 1.2 Known hazards on THIS Stalwart build (from ops memory)
- The built-in **firewall bans per source IP**; the API is pinned to
  `10.0.8.10` on `fidscript-mail`. Any admin call from a *new* source IP
  risks a ban → the "read ECONNRESET" failures. Do the admin change from the
  pinned/known source, or pre-whitelist.
- This build's **`x:Domain`/`x:Account` filtered queries are flaky** (return
  `[]` or the whole directory at random) — do not trust a single admin
  query's empty result as "not found".
- JMAP ignores `sinceState` (v0.16 quirk) — not relevant here but note the
  admin API surface is non-standard.

### 1.3 Rotation sequence (atomic-ish; verify at each gate)
Generate one strong password **P2** (≥ 24 chars, random). Do NOT reuse P1.

1. **Stalwart-side** — change the admin account's password P1→P2 on the
   running server, from the pinned source IP, via the Stalwart admin path
   (JMAP `x:` admin / the admin UI on `127.0.0.1:8090` that Traefik exposes).
   - **Gate 1:** immediately re-auth as the admin with **P2** (a trivial
     `x:Account`/`Session` call). If P2 is rejected, stop and roll back the
     Stalwart-side change (P2→P1) — do NOT proceed to the files.
2. **Host files** — once Gate 1 passes, write P2 into: `.env`
   (`STALWART_JMAP_PASSWORD`), `secrets/stalwart_admin_token(.txt)`,
   `secrets/stalwart_credentials.txt` (if it carries the password).
3. **API secrets table** — update the `STALWART_JMAP_PASSWORD` row to P2
   (the highest-priority source — this is the one that silently wins).
4. **Recreate the API** — per the standing rule, only via
   `cd /opt/fidscript-deploy/installer/docker && sudo docker compose up -d api`
   (loads `.env` + secrets). Recreate `fidscript_stalwart` too if its
   bootstrap re-reads the mounted token on boot.
5. **Gate 2 (all consumers):**
   - API JMAP admin: `x:Account/get` (list) succeeds with P2.
   - Mailbox CRUD: create+delete a throwaway mailbox on a test domain.
   - SMTP submission: send one test mail through `mail.`/`smtp.` (587/465).
   - Console/Grafana admin login (they share this identity): log in with P2.
   - **Rollback (if any consumer fails):** set every source back to P1
     (`.env`, secret files, table row), recreate `api` + `stalwart`, re-verify.
     The system returns to the known-good P1 state.

### 1.4 Handover
After Gate 2 all pass, **P1 is dead** and the operator's record of the admin
password is **P2**. P2 is shown once (same pattern as a mailbox password).
After handover: rotate the *other* shared consumers if any hold P1 in a
password manager / the console admin's own stored password hash (the console
admin row in Postgres stores a hash of the login password — if that login
password was P1, the operator sets a new console password from the UI once
logged in, since a hash can't be read back).

## Credential #2 — Evolution `AUTHENTICATION_API_KEY` (low urgency)
1. **Confirm-dead the public value**: a call to the Evolution API with the
   public `9497…` key should be rejected (it is not the live key `746b…`).
2. **Optional hygiene**: if you want the live key off the "ever-pasted-in-a
   repo" lineage, generate a new key, set it in the `platform-api` +
   `platform-postgres` container envs (Evolution reads it from container env,
   not a file — capture from `docker inspect` first), recreate those
   containers, and update any fidscript→Evolution caller. **Not required for
   the public leak**, since the leaked value is already the stale one.

## What this runbook deliberately does NOT do
- It does not change the SMTP *submission* password (`stalwart_submission_password`,
  `rdHd…`) — that value was **not** public.
- It does not touch the Instant offsite backup's age key (outside all backups,
  by design).
- Rollback is always possible to P1 until the operator confirms Gate 2 and the
  other consumers are re-keyed; only then is P1 purged.
