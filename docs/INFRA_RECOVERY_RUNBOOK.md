# FIDScript Infrastructure Recovery Runbook

**Scope:** the host-level reliability layer shipped in this wave — the
recovery controller, the full-platform backup/restore, and the build resource
protection. The FIDScript API is deliberately NOT the recovery authority:
this layer works when the API is wedged, dead, or absent (the 2026-12-28
incident: the API sat unhealthy for over an hour with nothing acting on it).

## 1. Components

| Component | Location | Runs as | Purpose |
|---|---|---|---|
| `fidscript-recovery.service` | `/etc/systemd/system/` → script in `/opt/fidscript-deploy/installer/ops/recovery/` | systemd, root, every 60s | Fleet recovery + tiered boot orchestration + data-integrity checks |
| `services.json` | `installer/ops/recovery/` | — | The recovery registry: which containers, tiers, health sources, deadlines, backoff |
| `recovery-state.json` + `recovery.log` + `boot-report.json` | `/opt/fidscript-deploy/ops/` | — | Controller state, event log, boot reports |
| `platform-backup.sh` | `installer/ops/backup/` | systemd timer, daily 04:30 UTC | Full-platform encrypted backup → B2 |
| `fidscript-backup-daily.timer` | `/etc/systemd/system/` | — | The daily timer (Persistent) |
| `platform-restore.sh` | `installer/ops/backup/` | manual / timer | Isolated (`--scratch`, default) or live (`--live --i-understand`) restore, always verified |
| `restore-test.sh` + `fidscript-restore-test.timer` | same | weekly, Sun 06:10 UTC | The automated restore drill (proof the backups are usable) |
| Build governor | `apps/api/.../runner/build-governor.service.ts` | in-API (async) | Live CPU/mem caps on the active build so a build can't starve the platform |
| `fidscript-instant-watchdog.service` | `/etc/systemd/system/` → script in `/opt/fidscript-deploy/installer/ops/watchdog/` | systemd, ops user, 30s loop | Per-stack probes (Instant pg/server, VIVENTURE api/console, host-space) + auto-remediation + incident heads-ups (email / webhook / optional WhatsApp). Container-gated: a target whose stack isn't installed is skipped, not failed |
| `fidscript-incoming-webhook.service` | same dir | systemd, ops user | Loopback-only (127.0.0.1:4879) receiver that fans external alert POSTs into the incident email channel (the closed alert loop) |

## 2. What the recovery controller does (and deliberately does not)

**Does:**
- Boots in tier order (base → data-layer → application → optional addons),
  health-gated, with per-tier deadlines. A broken optional addon cannot hold
  up the data layer.
- Restarts a service only for a **genuine failure**: the container is not
  running, it was OOM-killed, or it stays unhealthy *past the full
  observation window* (`deadline_seconds` — 15 min for the API/traefik/nats/
  dashboard class, 5 min for the light-probe data services, 10 min for the
  Instant JVM). **A running service whose healthcheck times out under CPU
  starvation is NOT restarted on a short timeout** — the 2026-12-28 storm
  (nats restarted 6× in 30 min, each restart resetting its own timer so it
  never reached healthy) came from treating "slow" as "dead". Slow is
  observed and logged; only sustained unhealthiness acts.
- Backoff ladder 1m → 5m → 15m → 1h between restarts of the same service;
  **≥3 restarts in 10 min halts further restarts for 1 hour and alerts**
  (a broken image must not flap the fleet).
- After every boot and after any postgres/stalwart/pgbouncer restart:
  row-count + store checks, and **auto-resyncs the pgbouncer userlist from
  `pg_authid`** — the drifted-SCRAM-verifier crash-loop class (the 2026-12-13
  incident) now heals itself instead of waiting for a human with psql.
- Alerts (Telegram when `TELEGRAM_BOT_TOKEN`/`CHAT_ID` are set in
  `installer/docker/.env` or `secrets/api.env`) on: restart-loop halt,
  restart that did not recover, missing container, boot-tier failure,
  data-check failure. Always also in `/opt/fidscript-deploy/ops/recovery.log`.

**Does not:**
- Restart `fidscript-<project>-*` app containers — the deployment engine owns
  their blue-green lifecycle (candidate, draining predecessor, rollback
  retention are legal "stopped" states there).
- Create containers. A deleted container gets an alert ("run
  `docker compose up -d`"), not a silent recreation.
- Replace `restart: unless-stopped` for crash-restart; it complements it.

### Commands

```bash
# live state of the controller's view
/opt/fidscript-deploy/installer/ops/recovery/recovery.py status
# its event log
tail -f /opt/fidscript-deploy/ops/recovery.log
# last boot report
cat /opt/fidscript-deploy/ops/boot-report.json
# force a boot-orchestration pass manually
/opt/fidscript-deploy/installer/ops/recovery/recovery.py boot
```

## 3. Backups

**What is in every bundle** (one age-encrypted file on B2 + manifest inside):

- `pg/` — globals + one `pg_dump -Fc` per database: `fidscript`, all
  `proj_*` customer databases, and the scratch/managed ones (the 11
  customer DBs were previously in **no** backup)
- `evolution-pg/` — the WhatsApp/Evolution Postgres (same shape)
- `stalwart-<ts>.tgz` — consistent RocksDB snapshot (Stalwart stopped for
  the ~30–90s window; the script asserts the stop actually landed)
- `functions-<ts>.tgz` — the deployed edge-function handlers
- `host-config-<ts>.tgz` — `secrets/` (34 files), `.env`, `api.env`,
  pgbouncer ini + userlist, traefik static/dynamic/certs, ACME/lego state,
  Instant `.env`, webmail SQLite + env (when present)
- `manifest.json` — components, sha256, sizes, database list, **row-count
  anchors** (identity.users / projects.projects / projects.deployments at
  backup time)

Offsite: `rclone remote b2-offsite`, bucket `fidscript-instantdb-backups`,
prefix `platform/` (the Instant job's own dumps live beside it). The age key
stays at `/home/ken/.backup/age.key` — **off every backup, by design**; if
the key is lost, the B2 bundles are unreadable. Keep a printed/offline copy
of the key somewhere the VPS cannot reach.

Retention: daily objects >7 days are pruned automatically; the 3 newest local
staging dirs are kept on-host for fast local restores.

**The fresh-VPS rule this makes possible:** copying `host-config`'s
`secrets/` + `.env` to the new host before `install.sh` runs means
`encryption_key`, `jwt_secret`, `postgres_password`, the Stalwart creds and
the pgbouncer userlist all survive — so no encrypted credential row becomes
undecryptable and pgbouncer cannot crash-loop on regeneration (the installer's
volume-guard only caught 3 of these cases before).

### Second offsite: the private Telegram backup channel (hourly)

The same pipeline runs **hourly** with `PLATFORM_BACKUP_TG=1`
(`fidscript-backup-telegram-hourly.timer`): the encrypted bundle is split
into 18 MiB parts (Bot-API download ceiling is 20 MB) and posted to the
private channel as documents. Per part the catalogue records
`message_id` + `file_id` + `t.me/c` link + sha256; a structured status
message + the manifest document go to the channel. B2 stays the primary
offsite — Telegram is the **independent** second destination for the
"VPS and B2 account both gone" case.

- **Credentials:** `installer/ops/backup/telegram.env` (mode 600,
  gitignored) — the bot token may post to the backup channel only; it never
  reaches logs, manifests, or channel messages. The hourly timer arms itself
  only when the token is present.
- **Catalogue:** `/opt/fidscript-deploy/ops/telegram-backups/` —
  `manifests/<id>.json`, `history.jsonl`, `last-success.json` (the marker a
  future watchdog backup-target reads).
- **Restore from Telegram:** `telegram-offsite-restore.py restore
  <id|latest>` re-downloads every part, verifies all sha256s, reassembles,
  and age-decrypts with the independently-custodied key; add `--scratch` to
  run the isolated drill end-to-end. `verify <id>` re-downloads every part
  without decrypting.
- **Concurrency:** the daily B2 and hourly TG runs share one flock
  (`/opt/fidscript-deploy/ops/lock-platform-backup.flock`) so Stalwart is
  never stopped twice at once.
- **No automatic remote deletion** (by design): retention is manual
  (`telegram-offsite.py` exposes the catalogue; deleting a channel message
  is an operator act, recorded).

## 4. Restore

```bash
# isolated drill (what the weekly timer runs): scratch postgres on 127.0.0.1:5433,
# scratch Stalwart on 18080, row counts vs manifest, report to
# /opt/fidscript-deploy/ops/restore-report.json. Exits non-zero if anything fails.
/opt/fidscript-deploy/installer/ops/backup/platform-restore.sh --scratch

# production restore (takes a fresh safety backup FIRST, swaps the Stalwart
# store with the pre-swap copy kept, verifies row counts):
/opt/fidscript-deploy/installer/ops/backup/platform-restore.sh --live --i-understand
```

Never trust a restore that did not pass the row-count check. A green weekly
report is the standing proof that "all data is well restored".

## 5. Build resource protection (P5 slice)

- `MAX_CONCURRENT_BUILDS=1` and `DEPLOY_RESOURCE_LOAD_CEILING=50` live in
  `installer/docker/.env` (the compose-interpolated file — the source of
  truth for the running container; `secrets/api.env` values for the same
  keys are SHADOWED by compose's `${KEY:-default}` interpolation, so editing
  api.env alone does nothing). This host's busy-floor load is ~10–30 even
  with nothing building, so the default ceiling (`cores * 1.5` = 6) held the
  queue forever (the 2026-12-28 "permanently busy host" deadlock). 50 means
  "veto a build only when the host is genuinely in the red".
- The in-API **BuildGovernor** (`BUILD_CPU_CAP`, `BUILD_MEM_CAP_MB`, both new
  env keys — defaults: half the host's cores, 4096 MB) live-caps the active
  BuildKit container with `docker update` and releases it when the build ends.
  Ships with the next API image build (it is code, not env).
- The host's daily `docker-space-maintenance` cron (03:30) and the space
  guard keep the disk under the sweep threshold; disk was reclaimed to 75%
  on 2026-12-28 so guard sweeps no-op instead of firing.

## 6. Incident patterns this wave closes

| Pattern (seen 2026-12-28 and earlier) | Closure |
|---|---|
| API unhealthy for >1h, nothing acting | controller restarts at 10-min deadline + verifies + alerts |
| `docker buildx prune` child wedging the API event loop | async exec path ships with the next API image; host-side cron prune is outside the API process; disk < sweep threshold |
| Two builds thrashing a small host (load ~40) | concurrency 1 + governor caps + load ceiling tuned to the host |
| Stuck/abandoned BUILDING rows after an API death | the queue's own 5-minute tick + boot-recovery re-drives them |
| pgbouncer SCRAM verifier drift → crash loop | controller auto-resyncs the userlist from `pg_authid` after every relevant restart |
| Data that only exists on one VPS (proj_* DBs, Stalwart, functions, secrets, ACME) | encrypted off-server bundle daily; weekly verified restore drill |
| Instant plane "not visible to this machine" | registered in the controller with an HTTP probe + 10-min JVM deadline |
| Wedged-but-running VIVENTURE API serving 404s (2026-12-31) | watchdog `/platform/status` probe: restart after 3 consecutive failures, compose recreate after 5 min, incident heads-up on every transition |
| Host root fs full (the GC-era incident chain) | watchdog space target: DEGRADED at 85%, DOWN at 90% — alert carries the safe prune commands, never auto-deletes content |

## 7. Follow-up wave (deliberately not this delivery)

- P4: `fidscript migrate` one-command VPS migration (the P2 bundle is its
  data source; see `docs/MIGRATION_DESIGN_2026-12-21.md`).
- P6: the FIDScript Admin infrastructure dashboard (server inventory,
  backup/restore history, recovery events) — reads the same state files.
- P7: multi-VPS; P8: Ansible provisioning.
- The durable fix for the *sync* exec paths still in the running image is the
  **surgical API image rebuild** (system-module working-tree changes only) —
  done once today's in-flight cutovers land, so the recreate does not kill a
  build.

## 8. Watchdog + incident channel

`installer/ops/watchdog/` ships the fleet's monitoring/notifications layer:
the platform watchdog (per-stack probes, auto-remediation, host-space
watching) and the loopback incoming-webhook receiver that closes the loop
with external watchdogs. Full docs: `installer/ops/watchdog/README.md`.
Operator surface on this host: the channel spec + tuning env + state live in
`/home/ken/fidscript-ops/` (the watchdog's `FIDSCRIPT_OPS_DIR`).
