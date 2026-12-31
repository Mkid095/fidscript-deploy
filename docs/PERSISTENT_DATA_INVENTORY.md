# Persistent Data Inventory — fidscript.com production host

**Audit date:** 2026-12-21 · Read-only audit. Sizing from `docker system df -v` (allocated) and in-container `du` (actual); DB contents from `docker exec … psql \l`/`count(*)`; bucket contents from in-container `ls`/`find`. **Secret values were never printed; only file names and sizes.**

Classification: **PRECIOUS** = customer/platform data, not regenerable · **CRITICAL** = secrets/keys whose loss breaks the platform · **REPRODUCIBLE** = rebuildable from source or reissuable · **CACHE** = disposable.

---

## 1. Main platform PostgreSQL — volume `fidscript_postgres`
- **Where:** named volume `fidscript_postgres` (docker-local driver), mounted into `fidscript_postgres` at `/var/lib/postgresql/data`. **2.764GB** (`docker system df -v`).
- **What's in it** (`psql -U fidscript -d fidscript -c '\l'` → 18 databases, PG 16.15):
  - `fidscript` — **1.77GB** — the platform schema: projects, users, orgs, deployments, domains, cron jobs, **encrypted secrets/credentials** (the Prisma tables the backup manifest counts).
  - 11 × `proj_<id>_<slug>_default` — customer project databases, 7.4–7.8MB each: `soostori` (2 of them: `proj_28e29ecb` used by the running app + `proj_e73a1af7` orphaned), `next_mavens`, `cerenity_scents`, `autoxmove`, `gmad`, `victor_wawesh`, `next`, plus test leftovers `teardown_cycle_test`, `provision_proof`, `cli_e2e_1795701023`.
  - Scratch: `fidscript_scratchtest`, `hand_scratch`, `mh_scratch` (~7MB each).
- **Precious vs reproducible:** **PRECIOUS.** The `proj_*` DBs hold customer app data; `fidscript` holds platform state incl. secrets.
- **Backup coverage:** the API's `PlatformBackupService` (daily 02:00 UTC cron, `pg_dump -Fc` of the **`fidscript` database only**) → gzip → AES-256-GCM → S3. **The `proj_*` customer databases are NOT in the automated backup** (verified in `platform-backup.service.ts: runPgDump` uses `admin.database` = `fidscript`). Gaps: per-project DBs, minio objects, nats, stalwart.

## 2. pgbouncer — `fidscript_pgbouncer`
- No persistent state of its own (pooler). State = **`/opt/fidscript-deploy/installer/docker/secrets/pgbouncer_userlist.txt`** (SCRAM-SHA-256 verifier, 1 line, uid-0600) + `pgbouncer.ini` (live: `auth_type=scram-sha-256`). Losing the userlist file = pgbouncer can't auth → all app DB connections fail. **CRITICAL** (host file, not in git).
- No other persistent state — pgbouncer is a pure pooler (no data directory).

## 3. Redis — volume `fidscript_redis`
- 25.96MB (AOF), currently **1 live key** (backup lock). **REPRODUCIBLE** — cache/locks only; safe to migrate empty.
- Evolution twin: `next-mavens-evolution-api_platform_redis` 24.58MB — cache; reproducible.

## 4. NATS — volume `fidscript_nats`
- **1.196GB** (in-container `du /data` = 1.16GB), all under `jetstream/jetstream/$G` (single JetStream stream `$G`).
- **PRECIOUS-ish**: event history the platform has emitted; not regenerable, but its value is diagnostic, not state-of-record. Migrate if history matters; otherwise re-derivable.

## 5. MinIO/RustFS (main) — volume `fidscript_minio` (rustfs 1.0.4, ~995MB)
- **Where:** `fidscript_minio` → `/data`; S3 API on `minio:9000`, console `:9001`; public hosts `storage.fidscript.com`/`s3.fidscript.com` (platform.yml), `MINIO_EXTERNAL_ENDPOINT=https://s3.fidscript.com`.
- **Buckets** (in-container `ls /data`):
  - `backups-platform` — **950MB** = **the platform backup store itself**: ~27 daily `postgres/*.dump.gz.enc` + `manifests/*.json.enc` (encrypted, 30-day retention, Dec 13…Dec 21 observed, ~35MB each). **PRECIOUS — it IS the only automated backup of the `fidscript` DB. Destination can be re-pointed to external S3 via the `platform-backup-destination` secret row, but no offsite copy exists.**
  - ~45 × `proj-*-assets` / `proj-*-deploys` buckets — customer uploads & deploy artifacts; observed sizes 4KB–28KB each (customer heavy assets actually live in Cloudinary/Instant storage; these hold small files). **PRECIOUS** (customer objects).
  - `bimi` — 28KB: BIMI logo files (.png/.svg, 3 objects).
- **Instant twin** — volume `self-hosting_minio_data` (rustfs `:latest`, 120.5kB allocated / 612kB actual): buckets `instant-bucket` + `app-backups` (Instant's own `S3_APP_BACKUPS_BUCKET`; ~empty). **REPRODUCIBLE-ish / PRECIOUS** (Instant app files; tiny today).

## 6. Stalwart mail — volume `fidscript_stalwart`
- **111.8MB**, RocksDB (bootstrap `config.json` = "RocksDb at /var/lib/stalwart"): **entire mail store (all customer mailboxes + spools), JMAP admin config, DKIM keys, TLS certs, principals** — plus the platform mail identity (`mail.fidscript.com` EHLO, SPF/DKIM/DMARC on parent domain).
- **PRECIOUS (top tier).** No backup of this volume exists anywhere (not in the postgres dump, not in B2). Losing it = losing customer email + DKIM signing keys.
- Also host-side: `/opt/fidscript-deploy/installer/config/stalwart/config.json` (bootstrap only, REPRODUCIBLE).

## 7. Edge functions — volume `fidscript_functions`
- **10.91MB** (`/data/functions` in the api container): deployed function handlers, 2 projects (4e40…: 1 function; ed96…: 20+ function dirs). **PRECIOUS** — deleting the volume re-breaks every deployed function URL (compose comment documents exactly this). Not in any backup.

## 8. App-runtime image registry — volume `fidscript_registry_data`
- 3.8MB: 6 repos (`autoxmove`, `autoxmove-12e109b6`, `fidscript-6d39d5fa`, `gmad-c1868e67`, `my-first-project`, `soostori-e1f845c4`) — **manifest/config blobs only, no layers** (6 blobs, 837–1625B). Effectively **REPRODUCIBLE** (re-push) and currently **useless for pulls** — the real image store is the host daemon (images 12.5GB + build cache 25.5GB, both **CACHE/REPRODUCIBLE** but the 11 older `autoxmove` tags and customer build history exist only there).
- Auth material: `secrets/app_runtime_registry_password_htpasswd.txt` (+ `.txt` pair). **CRITICAL.**

## 9. Traefik / ACME / edge state (host files + volumes)
- `fidscript_acme_dns` — **646.6kB** — `acme-dns.json` (LE ACME account + DNS-01 certs; last touched Dec 16). **CRITICAL**: re-issuing without the account state trips LE rate limits; migrate the file.
- `fidscript_acme_http` — 28.5kB — HTTP-01 store, effectively empty (wildcard path uses DNS-01). REPRODUCIBLE.
- `/opt/…/traefik/dynamic/{platform.yml, products.yml, dynamic-deployments.yml}` (6.3/11.2/10.3KB) — routers **written by the API at runtime** (rw mount). REPRODUCIBLE from the DB, but the first-boot router (`fidscript.com` → dashboard) is needed before the API is up. Migrate.
- `/opt/…/traefik/certs/wildcard/` — published `*.fidscript.com` cert: `fullchain.pem`/`privkey.pem` (Dec 20, in use) **plus a stale `fullchain.crt` (Dec 7)** — orphan duplicate.
- `/opt/…/acme-wildcard/state/` — **lego ACME account key + `_.fidscript.com.key`** (root 0600). **CRITICAL** (Let's Encrypt account identity + wildcard key; loss forces re-registration under the same CF account).
- `/opt/…/acme-wildcard/certs/certificates/` — first-generation cert copy (Dec 7, not mounted anywhere). Orphan.

## 10. Instant stack (self-hosting project)
- **`self-hosting_backend-db` — 439.3MB** — Instant PostgreSQL 17 (`instant` db, WAL-logical). **PRECIOUS (top tier)**: all Instant apps' data live here.
  - Backup: **daily cron 05:06** `/home/ken/scripts/backup-instantdb.sh` → `pg_dump -Fc` + globals → `/home/ken/data/backups/` (7-day retention, ~65MB/day dumps observed Dec 14–20) → age-encrypted tar → **B2 offsite `fidscript-instantdb-backups/instantdb/YYYY/MM/DD`** (last success 2026-12-20, 65.7MB uploaded, SHA256 logged). **This is the only offsite backup on the host.** The rustfs buckets are NOT in that tar (dump + globals only).
- **`self-hosting_server_config` — 717B** — generated server config. REPRODUCIBLE.
- **`self-hosting_maven-repo` — 917.6kB** — published Maven packages (registry.nextmavens.com/maven). PRECIOUS.
- **`self-hosting_minio_data`** — see §5.
- Host files: `/home/ken/projects/core/instant/self-hosting/.env` (all Instant secrets: POSTGRES creds, S3/MINIO root creds, RESEND/STRIPE/POSTMARK/SENDGRID/GOOGLE-OAUTH/SMTP keys) — **CRITICAL, gitignored, lives only on the host**; `backups/20260903-045536` (24kB). The `instant-server:fidscript` image source = external repo `/home/ken/projects/core/instant` (Clojure fork).

## 11. WhatsApp/Evolution generation
- **`next-mavens-evolution-api_platform_postgres` — 173.6MB** — Evolution API DB: **4 WhatsApp instances, 1,682 chats** (session credentials, phone numbers, history). **PRECIOUS (top tier)** — no backup anywhere (not in the fidscript dump, not in the Instant B2 job).
- **`next-mavens-evolution-api_platform_instances` — 0B** (5 empty instance-id dirs). REPRODUCIBLE.
- **`next-mavens-evolution-api_platform_redis` — 24.58MB**. REPRODUCIBLE.
- `/home/whatsapp/` — **migrated 2026-12-31 → `/home/ken/projects/viventure/`** (full VIVENTURE source + compose + `.env.phase1` + the team's daily SQL dumps under `backups/` — the ONLY backup of the top-tier DB above, now under ken's tree, with cron re-pointed to run from there). Old home is empty; user `whatsapp` slated for deletion.
- API keys for this gen: `secrets/evolution_api_key[.txt]` + Evolution's own `AUTHENTICATION_API_KEY`/`PLATFORM_INTERNAL_API_KEY` (container env only — **not on disk in a file**; capture from `docker inspect` before migration, values redacted here).

## 12. npm registry (Verdaccio)
- **`/opt/nextmavens-registry/` — 1.1GB on the host filesystem** (not a docker volume!): `storage/` **1005MB** (npm packages incl. scoped `@fidscript/*`, `@babel`, `@electron`…), `conf/config.yaml` **+ 4 .bak files** (Oct 21 → Dec 19), `plugins/`, `static/` 80kB, `certs/` 12kB.
- **PRECIOUS**: user-published packages exist only here. Backup = `scripts/backup.sh` → `/home/ken/backups/verdaccio/` **manual, last run Oct 6 (20kB tarball — likely empty storage at the time)**. No cron. **Migrate the whole dir.**

## 13. Secrets directory — `/opt/fidscript-deploy/installer/docker/secrets/` (34 files, host-only, never in git)
Enumerated (names only, no values):
`api.env` (81-key runtime env incl. `DATABASE_URL`, `REDIS_URL`, `POSTGRES_PASSWORD`, minio keys, SMTP creds) · `app_runtime_registry_password` (+`.txt`, +`_htpasswd` +`.txt`) · `cf_api_token` (+`.txt`) · `db_admin_password` (+`.txt`) · `encryption_key` (+`.txt`) · `evolution_api_key` (+`.txt`) · `instant_superuser_token` (+`.txt`) · `jwt_secret` (+`.txt`) · `observability_grafana_password.txt` (orphan — no service running uses it) · `pgbouncer_userlist.txt` · `postgres_password` (+`.txt`) · `redis_password` (+`.txt`) · `stalwart_admin_token` (+`.txt`) · `stalwart_credentials.txt` · `stalwart_submission_password` · `stalwart_webhook_secret` (+`.txt`) · `webmail_sso_secret` (+`.txt`).
Plus: `../.env` (22 live keys) + `.env.bak-20261214` (14 keys); `apps/webmail/.env.webmail` (webmail SSO + config).
**All CRITICAL.** `api.env` is also `env_file`'d into pgbouncer, and bind-mounted rw-readable into the api container.

## 14. Orphaned observability state
- `fidscript_prometheus_data` **3.766GB** (metrics history), `fidscript_loki_data` **2.329GB** (log history), `fidscript_grafana_data` **14.61MB** (dashboards + grafana admin creds). All `LINKS 0`. **PRECIOUS (history) but no service consumes them today**; 6.11GB of reclaimable disk. Decision at migration: keep Loki history (only copy of project request/app logs), drop Prometheus.

## 15. Everything else on the host filesystem
- `/opt/fidscript-deploy/` — 1.4GB checkout (shallow clone, dirty): **REPRODUCIBLE except** the host-only files it contains: `.env`/`.env.bak`, `secrets/`, `acme-wildcard/state/`, `traefik/certs/`, `traefik/dynamic/`, `config/nats-server.conf`, `config/stalwart/config.json`, and the nested stale `docker/docker/` dir (Dec 14 — safe to delete after migration).
- `/opt/nextmavens-registry/` — see §12.
- `/opt/fidscript-mcp-runner.mjs` + `/etc/systemd/system/{fidscript-webmail,instant-mcp-http*}` + `/home/ken/scripts/{backup-instantdb.sh,backup-offsite.sh}` + `/home/ken/.backup/age.key` (**CRITICAL** — needed to decrypt offsite tars; lives outside every backup) + `/home/ken/data/backups/` (7-day Instant dumps) + `/home/ken/logs/instantdb-backup.log`.
- `/home/whatsapp/` — empty (VIVENTURE tree migrated 2026-12-31 to `/home/ken/projects/viventure/`).
- Docker daemon state: **12.5GB images** (incl. `whatsapp-nextmavens` 1.37GB, `platform-api` 2.02GB, `fidscript-api` 1.39GB, 5 customer app images 216–230MB each, 11 stale autoxmove tags) + **25.5GB build cache**. CACHE/REPRODUCIBLE from repos + git — but rebuilding the 3-generation fleet from zero is the one place a "single platform" rebuild diverges, because **two images come from the external `core/instant` repo** (the evolution-generation images' source now exists on this host since 2026-12-31: `/home/ken/projects/viventure/{next-mavens-evolution-api,whatsapp-nextmavens}`).

## 16. Migration-critical summary (the do-not-lose list)
> **2026-12-28:** items 1, 2, 4, 5, 6, 7, 8, 9 now have an encrypted off-server
> copy via the full-platform backup (`installer/ops/backup/platform-backup.sh`,
> daily 04:30 → B2 `fidscript-instantdb-backups/platform/`, age-encrypted,
> manifest + row-count anchors, weekly verified restore drill). Details:
> `docs/INFRA_RECOVERY_RUNBOOK.md`.
>
> **2026-12-31:** a second, independent off-server copy: the same encrypted
> bundle is split into 18 MiB parts and uploaded **hourly** to a private
> Telegram backup channel (`installer/ops/backup/telegram-offsite.py`). The
> local catalogue (`/opt/fidscript-deploy/ops/telegram-backups/`) keeps the
> manifest, `message_id`/`file_id` pairs, `t.me/c` links and sha256s — so a
> restore can pull any backup straight out of Telegram on a fresh host
> (`telegram-offsite-restore.py restore <id|latest>`). No automatic remote
> deletion.

1. `fidscript_postgres` volume (platform + proj_* DBs) — **now in the full-platform backup (all DBs + globals)**
2. `fidscript_stalwart` volume (mail + DKIM) — **now in the full-platform backup (consistent stop-snapshot)**
3. `self-hosting_backend-db` (Instant DB; has B2 offsite ✓)
4. `next-mavens-evolution-api_platform_postgres` (WhatsApp instances/chats) — **now in the full-platform backup (evolution-pg/)**
5. `fidscript_minio` (customer assets + `backups-platform` = the only pg-dump archive) — **now mirrored off-server** (the backup store itself is in the B2 mirror)
6. `secrets/` + both `.env` files + `/home/…/instant/self-hosting/.env` + age key — **secrets/.env/instant-env in the backup (host-config/); the age key itself stays off every backup by design**
7. `acme-wildcard/state` (LE account + wildcard key) + `fidscript_acme_dns` — **state now in the backup**
8. `/opt/nextmavens-registry` storage (npm packages) — **now in the B2 mirror**
9. `fidscript_functions`, `fidscript_nats`, maven-repo, verdaccio, registry data — **functions now in the backup; NATS/JetStream is re-derivable**
10. Host services + crons (webmail, mcp-http, instantdb backup, space maintenance, **the recovery controller + backup/restore timers**) — re-declare on the new VPS (the timers are installed by `install-recovery.sh` / `install-backup.sh`)
11. The Telegram offsite channel's records live in the catalogue
    (`/opt/fidscript-deploy/ops/telegram-backups/`) — **the channel itself
    (not the catalogue) is the recovery source**: a fresh VPS can restore from
    the channel with just the bot token + the age key; re-arm the hourly timer
    via `install-backup.sh` after migrating the `ops/` catalogue
