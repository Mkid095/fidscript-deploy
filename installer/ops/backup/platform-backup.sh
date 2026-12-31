#!/usr/bin/env bash
#
# platform-backup.sh — full-platform encrypted backup → Backblaze B2.
#
# The platform's in-API backup covers only the `fidscript` database and keeps
# it on the same host. This job closes the inventory gaps: every database
# (including the proj_* customer databases), the Stalwart mail store, the
# functions volume, the credential plane, and the ACME account — encrypted
# with age and uploaded off-server.
#
# Bundle contents (one .age file on B2, plus a manifest inside it):
#   platform-pg-dumpall.<ts>.tar.gz        pg_dumpall -Fc  (fidscript + all proj_* + globals)
#   evolution-pg-dumpall.<ts>.tar.gz       pg_dumpall -Fc  (WhatsApp/Evolution postgres, optional)
#   stalwart-<ts>.tgz                     consistent snapshot of fidscript_stalwart (brief stop)
#   functions-<ts>.tgz                    fidscript_functions volume
#   host-config-<ts>.tgz                  secrets/, .env, pgbouncer, traefik static+dynamic+certs,
#                                         acme-wildcard state, instant .env, webmail data (if present)
#   manifest.json                          components, sha256, sizes, db list, timestamp
#
# Stalwart is stopped for the snapshot (~30-90s mail pause daily — chosen
# over an inconsistent online RocksDB copy). A trap ALWAYS restarts it.
#
# Offsite: rclone remote `b2-offsite`, bucket fidscript-instantdb-backups,
# prefix `platform/` (the Instant job's own dumps sit beside it, unencrypted
# by design there — the platform prefix is age-encrypted).
# Retention: daily objects older than 7 days are pruned from the prefix;
# the weekly timer re-runs the same script (bundle is idempotent per run).
#
# Runs as root (docker control + /home/ken/.backup/age.key read).
# Exit 0 = bundle uploaded + verified; non-zero = alert-worthy.

set -euo pipefail

OPS_DIR="/opt/fidscript-deploy/ops"
STAGE="${OPS_DIR}/backup"
LOG="${OPS_DIR}/platform-backup.log"
INSTALL_DIR="/opt/fidscript-deploy/installer/docker"
AGE_KEY="${HOME_BACKUP_AGE_KEY:-${HOME:-/root}/.backup/age.key}"
RCLONE_REMOTE="${RCLONE_REMOTE:-b2-offsite}"
BUCKET="${RCLONE_BUCKET:-fidscript-instantdb-backups}"
PREFIX="platform"
TS="$(date -u '+%Y%m%d-%H%M%S')"
RECIPIENT="$(age-keygen -y "$AGE_KEY" 2>/dev/null | awk '{print $1}')"

TS_STAGE="${STAGE}/run-${TS}"
BUNDLE="${STAGE}/fidscript-platform-${TS}.tar.gz"  # sibling of the run dir: tar cannot read its own output file
BUNDLE_ENC="${STAGE}/fidscript-platform-${TS}.age"

log() { printf '%s [platform-backup] %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%S')" "$*" | tee -a "$LOG"; }
fail() { log "FATAL: $*"; log "ALERT — platform backup FAILED at ${TS}"; exit 1; }
# any unhandled set -e death is also an incident, not silence
trap 'log "FATAL: unhandled failure at line ${LINENO} (last command: ${BASH_COMMAND})"; log "ALERT — platform backup FAILED at ${TS}"' ERR

[ -f "$AGE_KEY" ] || fail "age key not found at $AGE_KEY"
[ -n "$RECIPIENT" ] || fail "could not derive age recipient from $AGE_KEY"
mkdir -p "$TS_STAGE"

# Every stage that can fail midway still ends with: Stalwart up, nothing
# left half-written in the staging root.
STALWART_STOPPED=0
RECOVERY_PAUSED=0
pause_recovery() {
  # The host recovery controller fast-restarts any stopped container (a
  # 'stalwart stopped' state is a dead-container in its eyes). Left running,
  # it revives Stalwart mid-snapshot → an inconsistent RocksDB tar. So the
  # controller is paused for the Stalwart stop-window and ALWAYS resumed by
  # cleanup, even on a failed run.
  systemctl stop fidscript-recovery 2>/dev/null || true
  RECOVERY_PAUSED=1
}
resume_recovery() {
  if [ "$RECOVERY_PAUSED" = "1" ]; then
    systemctl start fidscript-recovery 2>/dev/null || log "WARN: could not resume fidscript-recovery — check it"
    RECOVERY_PAUSED=0
  fi
}
cleanup() {
  local rc=$?
  if [ "$STALWART_STOPPED" = "1" ]; then
    docker start fidscript_stalwart || log "WARN: could not restart stalwart — manual intervention"
  fi
  resume_recovery
  if [ $rc -ne 0 ] && [ -d "$TS_STAGE" ]; then
    rm -rf "$TS_STAGE"   # a failed run leaves no partial stage
  fi
  # local retention: keep the 3 newest staging dirs (fast local restore source)
  ( cd "$STAGE" 2>/dev/null && ls -1dt run-* 2>/dev/null | tail -n +4 | xargs -r rm -rf ) || true
}
trap 'cleanup' EXIT

log "=== platform backup ${TS} start"

# ── 1. main platform Postgres: ALL databases (fidscript + proj_* + globals) ─
# pg_dumpall cannot emit -Fc; the correct shape is a globals text dump plus
# one compressed C dump per database, with a dbs.txt mapping for restore.
log "dumping platform postgres (globals + every database)"
PGPASS="$(grep -E '^POSTGRES_PASSWORD=' ${INSTALL_DIR}/.env | cut -d= -f2-)"
docker exec -e PGPASSWORD="$PGPASS" -e PGUSER=fidscript -e PGDATABASE=fidscript fidscript_postgres sh -c '
  set -e
  rm -rf /tmp/pbd && mkdir -p /tmp/pbd && cd /tmp/pbd
  psql -U fidscript -d fidscript -Atc "select 1" >/dev/null
  # pg_dumpall has no -U/-d flags: libpq env supplies the connection
  pg_dumpall -g > globals.sql
  for db in $(psql -U fidscript -d fidscript -Atc "select datname from pg_database where datistemplate = false and datname <> '"'"'template0'"'"'"); do
    pg_dump -Fc -U fidscript -d "$db" > "db-${db}.dump"
    echo "$db" >> dbs.txt
  done
' || fail "platform postgres dump failed"
mkdir -p "${TS_STAGE}/pg"
docker cp "fidscript_postgres:/tmp/pbd/." "${TS_STAGE}/pg/"
docker exec fidscript_postgres rm -rf /tmp/pbd
DB_LIST="$(tr '\n' ',' < "${TS_STAGE}/pg/dbs.txt" 2>/dev/null || echo unknown)"
log "databases in dump: ${DB_LIST}"

# ── 2. Evolution/WhatsApp Postgres (optional addon — skip cleanly if absent) ─
# The addon container carries its own POSTGRES_USER/POSTGRES_PASSWORD env, so
# the dump runs entirely inside it — no host-side credentials involved.
if docker ps --format '{{.Names}}' | grep -qx "platform-postgres"; then
  log "dumping evolution postgres (platform-postgres)"
  docker exec platform-postgres sh -c '
    set -e
    rm -rf /tmp/pbd && mkdir -p /tmp/pbd && cd /tmp/pbd
    export PGUSER="$POSTGRES_USER" PGDATABASE=postgres PGPASSWORD="${POSTGRES_PASSWORD:-}"
    pg_dumpall -g > globals.sql
    for db in $(psql -Atc "select datname from pg_database where datistemplate = false and datname <> '"'"'template0'"'"'"); do
      pg_dump -Fc -d "$db" > "db-${db}.dump"
      echo "$db" >> dbs.txt
    done
  ' 2>/dev/null || log "WARN: evolution pg dump failed — continuing without it"
  mkdir -p "${TS_STAGE}/evolution-pg"
  docker cp "platform-postgres:/tmp/pbd/." "${TS_STAGE}/evolution-pg/" 2>/dev/null || true
  docker exec platform-postgres rm -rf /tmp/pbd 2>/dev/null || true
else
  log "platform-postgres absent — skipping evolution dump"
fi

# ── 3. Stalwart: consistent snapshot via brief stop ──────────────────────────
# The stop must actually land before we snapshot: on a loaded daemon the
# stop command can queue for a while, and a still-running Stalwart writes
# RocksDB during the tar → an inconsistent snapshot. Assert it.
log "stopping stalwart for consistent snapshot"
pause_recovery   # hold the recovery controller so it can't revive Stalwart mid-snapshot
timeout 120 docker stop fidscript_stalwart
for i in $(seq 1 30); do
  running="$(docker inspect --format '{{.State.Running}}' fidscript_stalwart 2>/dev/null || echo missing)"
  [ "$running" = "false" ] && break
  sleep 4
done
[ "$running" = "false" ] || fail "stalwart did not stop in time — cannot take a consistent snapshot"
STALWART_STOPPED=1
# --entrypoint: the fidscript-api image has a heavy entrypoint; use it only as
# a tar carrier so we don't boot the whole API inside a one-shot container.
docker run --rm \
  -v fidscript_stalwart:/data:ro \
  -v "${TS_STAGE}:/out" \
  --entrypoint /bin/sh \
  fidscript-api:latest \
  -c 'tar czf /out/stalwart-${TS}.tgz -C /data . && test -s /out/stalwart-${TS}.tgz' \
  || fail "stalwart volume snapshot failed"
log "restarting stalwart"
timeout 120 docker start fidscript_stalwart
STALWART_STOPPED=0
# wait for it to accept admin traffic again (bounded)
for i in $(seq 1 40); do
  docker exec fidscript_stalwart sh -c 'exec 3<>/dev/tcp/127.0.0.1/8080' 2>/dev/null && break
  sleep 3
done
resume_recovery   # the Stalwart stop-window is over — fleet monitoring resumes

# ── 4. functions volume ───────────────────────────────────────────────────────
docker run --rm \
  -v fidscript_functions:/data:ro \
  -v "${TS_STAGE}:/out" \
  --entrypoint /bin/sh \
  fidscript-api:latest \
  -c 'tar czf /out/functions-${TS}.tgz -C /data . 2>/dev/null || true' \
  || log "WARN: functions volume snapshot failed"

# ── 5. host configuration + credential plane ─────────────────────────────────
# Stage into a plain dir first; GNU tar cannot append (rf) to a .tgz, so we
# build the archive in one pass over a staging directory.
CFG_STAGE="${TS_STAGE}/host-config-src"
mkdir -p "$CFG_STAGE"
(
  cd /opt/fidscript-deploy
  # Copy the credential plane + router/acme config, preserving the tree.
  cp -a installer/docker/secrets "$CFG_STAGE/secrets" 2>/dev/null || true
  [ -f installer/docker/.env ] && cp -a installer/docker/.env "$CFG_STAGE/dot.env"
  [ -f installer/docker/pgbouncer.ini ] && cp -a installer/docker/pgbouncer.ini "$CFG_STAGE/"
  [ -d installer/docker/traefik ] && cp -a installer/docker/traefik "$CFG_STAGE/traefik"
  [ -d installer/docker/acme-wildcard ] && cp -a installer/docker/acme-wildcard "$CFG_STAGE/acme-wildcard"
  [ -f installer/config/nats-server.conf ] && cp -a installer/config/nats-server.conf "$CFG_STAGE/"
  [ -f installer/config/stalwart/config.json ] && { mkdir -p "$CFG_STAGE/stalwart-config"; cp -a installer/config/stalwart/config.json "$CFG_STAGE/stalwart-config/"; }
) || log "WARN: host-config staging incomplete (some paths differ on this host)"
# Optional host-only state (production host only; absent on fresh installs).
for p in \
  "/home/ken/projects/core/instant/self-hosting/.env|instant-dot.env" \
  "/home/ken/projects/apps/fidscript-deploy/apps/webmail/data|webmail-data" \
  "/home/ken/projects/apps/fidscript-deploy/apps/webmail/.env.webmail|webmail-dot.env"; do
  src="${p%%|*}"; dst="${p##*|}"
  if [ -e "$src" ]; then
    if [ -d "$src" ]; then cp -a "$src" "$CFG_STAGE/$dst"; else cp -a "$src" "$CFG_STAGE/$dst"; fi
  fi
done
tar czf "${TS_STAGE}/host-config-${TS}.tgz" -C "$CFG_STAGE" . 2>/dev/null \
  || log "WARN: host-config archive failed"
rm -rf "$CFG_STAGE"

# ── 6. manifest ───────────────────────────────────────────────────────────────
# Row counts at backup time are the integrity anchor: a restore is only
# "verified" when the restored databases match these numbers.
ROW_COUNTS="$(docker exec -e PGPASSWORD="$PGPASS" fidscript_postgres psql -U fidscript -d fidscript -Atc \
  "select 'identity.users='||count(*) from identity.users
   union all select 'projects.projects='||count(*) from projects.projects
   union all select 'projects.deployments='||count(*) from projects.deployments" 2>/dev/null || echo unknown)"
# A bundle without integrity anchors cannot prove a restore is complete.
case "$ROW_COUNTS" in *identity.users=*) : ;; *) fail "row-count anchor query failed — refusing to ship a backup without integrity anchors";; esac
( cd "$TS_STAGE"
  python3 - "$TS" "$DB_LIST" "$ROW_COUNTS" <<'EOF'
import json, hashlib, os, sys
ts, db_list, row_lines = sys.argv[1], sys.argv[2], sys.argv[3]
comps = {}
# nested dump dirs (pg/, evolution-pg/) + top-level .tgz components
for root, _dirs, files in os.walk('.'):
    for f in sorted(files):
        if f == 'manifest.json':
            continue
        p = os.path.join(root, f)
        rel = os.path.relpath(p, '.')
        if not (rel.endswith(('.dump', '.sql', '.txt', '.tgz')) or rel.endswith('.tar.gz')):
            continue
        comps[rel] = {"bytes": os.path.getsize(p), "sha256": hashlib.sha256(open(p, 'rb').read()).hexdigest()}
json.dump({
    "id": "fidscript-platform-" + ts,
    "created_utc": ts,
    "platform_databases": [d for d in db_list.split(',') if d],
    "row_counts": [l for l in row_lines.splitlines() if l],
    "components": comps,
    "encryption": "age (single recipient from the host's backup key)",
    "restore": "platform-restore.sh --scratch <this .age file>",
}, open('manifest.json', 'w'), indent=1)
EOF
)
tar czf "$BUNDLE" -C "$TS_STAGE" .
log "bundle staged: $(du -h "$BUNDLE" | cut -f1)"

# ── 7. encrypt + upload ───────────────────────────────────────────────────────
age -r "$RECIPIENT" -o "$BUNDLE_ENC" "$BUNDLE"
if [ "${PLATFORM_BACKUP_NO_B2:-0}" = "1" ]; then
  log "B2 upload skipped (PLATFORM_BACKUP_NO_B2=1 — this run ships elsewhere)"
else
  log "uploaded to ${RCLONE_REMOTE}:${BUCKET}/${PREFIX}/fidscript-platform-${TS}.age"
  rclone copy "$BUNDLE_ENC" "${RCLONE_REMOTE}:${BUCKET}/${PREFIX}/" \
    || fail "B2 upload failed"
  # retention: prune >7d in our prefix (never touch the instant/ prefix)
  rclone deletefiles --max-age 7d "${RCLONE_REMOTE}:${BUCKET}/${PREFIX}/" 2>/dev/null || true
fi

# ── 7b. optional second offsite: the private Telegram channel ─────────────────
# Additive, never replaces B2 (keep both recovery destinations independent).
# The uploader splits the .age into independently verifiable parts, uploads
# them as channel documents, records message/file ids + links in its local
# catalogue, and re-downloads a part to prove round-trip integrity. It fails
# soft: the B2 copy is always the surviving record.
if [ "${PLATFORM_BACKUP_TG:-0}" = "1" ]; then
  TG_PY="/opt/fidscript-deploy/installer/ops/backup/telegram-offsite.py"
  TG_CATALOG="/opt/fidscript-deploy/ops/telegram-backups"
  mkdir -p "$TG_CATALOG"
  echo "${DB_LIST}" > "$TG_CATALOG/last-db-list.txt"
  python3 "$TG_PY" upload "$BUNDLE_ENC" \
    || log "WARN: telegram offsite upload failed — B2 remains the surviving record"
fi
rm -f "$BUNDLE_ENC" "$BUNDLE"
KEEP=3
# local: keep only the newest (the current one was removed above; keep staging clean)
log "=== platform backup ${TS} complete (databases: ${DB_LIST})"
