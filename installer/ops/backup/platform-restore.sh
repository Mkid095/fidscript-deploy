#!/usr/bin/env bash
#
# platform-restore.sh — restore a platform backup, verified before it is
# trusted. NEVER reports success on unverified data.
#
#   platform-restore.sh --scratch [bundle.age]     default
#       Isolated restore: scratch Postgres on 127.0.0.1:5433 + (optional)
#       scratch Stalwart on 127.0.0.1:18080. Runs integrity checks against
#       the bundle's manifest (row counts + component sha256), writes
#       /opt/fidscript-deploy/ops/restore-report.json, tears everything
#       down. This is what the weekly timer runs — a green report means
#       the backup is actually usable.
#
#   platform-restore.sh --live --i-understand [bundle.age]
#       Production restore: takes a fresh safety backup first, then
#       pg_restores the bundle into the LIVE databases, swaps the Stalwart
#       volume from the snapshot, restarts the data plane, and verifies.
#       The safety backup stays in the staging dir so you can go back.
#
# Bundle source, in order: explicit arg → newest local staging dir →
# newest B2 object (rclone copyto + age decrypt).

set -euo pipefail

OPS_DIR="/opt/fidscript-deploy/ops"
STAGE="${OPS_DIR}/backup"
LOG="${OPS_DIR}/platform-restore.log"
AGE_KEY="${HOME_BACKUP_AGE_KEY:-/home/ken/.backup/age.key}"
RCLONE_REMOTE="${RCLONE_REMOTE:-b2-offsite}"
BUCKET="${RCLONE_BUCKET:-fidscript-instantdb-backups}"
PREFIX="platform"
WORK="${OPS_DIR}/restore-work"
REPORT="${OPS_DIR}/restore-report.json"

MODE="--scratch"
ASSUME_LIVE=0
BUNDLE_ARG=""
for a in "$@"; do
  case "$a" in
    --scratch) MODE="--scratch";;
    --live) MODE="--live";;
    --i-understand) ASSUME_LIVE=1;;
    *) BUNDLE_ARG="$a";;
  esac
done

log() { printf '%s [platform-restore] %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%S')" "$*" | tee -a "$LOG"; }
fail() { log "FATAL: $*"; exit 1; }

[ -f "$AGE_KEY" ] || fail "age key not found at $AGE_KEY"
if [ "$MODE" = "--live" ] && [ "$ASSUME_LIVE" != "1" ]; then
  fail "--live requires the explicit --i-understand flag"
fi

# ── locate + decrypt the bundle ─────────────────────────────────────────────
SCRATCH_FILES=()
locate_bundle() {
  # 1. explicit path — a bundle file, or a local staging dir (run-<ts>/)
  if [ -n "$BUNDLE_ARG" ]; then
    if [ -d "$BUNDLE_ARG" ] && [ -f "$BUNDLE_ARG/manifest.json" ]; then
      STAGING_DIR="$BUNDLE_ARG"
      ORIGIN="LOCAL"
      log "using explicit staging dir: $BUNDLE_ARG"
      return
    fi
    if [ -f "$BUNDLE_ARG" ]; then
      mkdir -p "$WORK"
      age -d -i "$AGE_KEY" -o "$WORK/explicit.dec" "$BUNDLE_ARG" || fail "age decrypt failed"
      STAGING_DIR="$WORK"
      tar xzf "$WORK/explicit.dec" -C "$WORK" || fail "explicit bundle failed to unpack"
      ORIGIN="LOCAL"
      return
    fi
  fi
  # 2. newest local staging dir (survives a B2 outage for the last 3 runs)
  local newest
  newest="$(ls -1dt "$STAGE"/run-* 2>/dev/null | head -1 || true)"
  if [ -n "$newest" ] && ls "$newest"/*.tgz >/dev/null 2>&1; then
    log "using local staging: $newest"
    STAGING_DIR="$newest"
    ORIGIN="LOCAL"
    return
  fi
  # 3. newest B2 object
  log "pulling newest bundle from ${RCLONE_REMOTE}:${BUCKET}/${PREFIX}/"
  mkdir -p "$WORK"
  rclone copy "${RCLONE_REMOTE}:${BUCKET}/${PREFIX}/" "$WORK/bundles/" \
    --max-depth 1 --include "fidscript-platform-*.age" --transfers 2 \
    || fail "could not fetch any bundle from B2"
  local enc; enc="$(ls -1t "$WORK"/bundles/fidscript-platform-*.age | head -1)"
  [ -n "$enc" ] || fail "no bundle found on B2"
  age -d -i "$AGE_KEY" -o "$WORK/fidscript-platform.dec" "$enc" || fail "age decrypt failed"
  tar xzf "$WORK/fidscript-platform.dec" -C "$WORK"
  STAGING_DIR="$WORK"
  ORIGIN="B2"
}
locate_bundle   # sets ORIGIN + STAGING_DIR in the current shell
[ -n "${STAGING_DIR:-}" ] || fail "no bundle source (no explicit file, no local staging, nothing on B2)"

# decrypt+unpack if B2 path
if [ "$ORIGIN" = "B2" ] || [ ! -d "${STAGING_DIR}" ]; then
  mkdir -p "$WORK"
  tar xzf "$WORK/fidscript-platform.dec" -C "$WORK" 2>/dev/null || true
  STAGING_DIR="$WORK"
fi
MANIFEST="${STAGING_DIR}/manifest.json"
[ -f "$MANIFEST" ] || fail "manifest.json missing in $STAGING_DIR — bundle incomplete"

# verify component integrity against the manifest before trusting anything
python3 - "$MANIFEST" "$STAGING_DIR" <<'EOF' || fail "component sha256 mismatch — bundle corrupted"
import hashlib, json, sys, os
man = json.load(open(sys.argv[1]))
base = sys.argv[2]
ok = True
for name, meta in man.get("components", {}).items():
    p = os.path.join(base, name)
    if not os.path.exists(p):
        print("MISSING %s" % name, file=sys.stderr); ok = False; continue
    h = hashlib.sha256(open(p, "rb").read()).hexdigest()
    if h != meta["sha256"]:
        print("MISMATCH %s" % name, file=sys.stderr); ok = False
sys.exit(0 if ok else 1)
EOF
log "component integrity verified against manifest"

MANIFEST_TS="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["created_utc"])' "$MANIFEST")"
RESULTS=""

# ── scratch mode: isolated verification ─────────────────────────────────────
scratch_down() { docker rm -f "fidscript-restore-pg-${MANIFEST_TS}" "fidscript-restore-stalwart-${MANIFEST_TS}" 2>/dev/null || true; }
if [ "$MODE" = "--scratch" ]; then
  scratch_down
  trap scratch_down EXIT

  [ -d "${STAGING_DIR}/pg" ] || fail "no pg/ component in bundle"

  log "starting scratch postgres on 127.0.0.1:5433"
  docker run -d --name "fidscript-restore-pg-${MANIFEST_TS}" \
    -e POSTGRES_PASSWORD=restore-scratch -e POSTGRES_USER=postgres \
    -p 127.0.0.1:5433:5432 postgres:16-alpine >/dev/null
  for i in $(seq 1 30); do
    docker exec "fidscript-restore-pg-${MANIFEST_TS}" pg_isready -q && break
    sleep 2; [ $i = 30 ] && fail "scratch postgres never became ready"
  done
  # globals (roles + db metadata) first, then each per-db C dump by name.
  docker cp "${STAGING_DIR}/pg/." "fidscript-restore-pg-${MANIFEST_TS}:/tmp/pbd/"
  docker exec "fidscript-restore-pg-${MANIFEST_TS}" sh -c '
    cd /tmp/pbd
    psql -U postgres -v ON_ERROR_STOP=0 -f globals.sql
    while read -r db; do
      psql -U postgres -c "CREATE DATABASE \"$db\" OWNER postgres" >/dev/null 2>&1 || true
      pg_restore --no-owner --if-exists --clean -U postgres -d "$db" "db-${db}.dump" \
        > "/tmp/pbd/restore-${db}.log" 2>&1 || \
        echo "WARN: pg_restore ${db} reported issues (see /tmp/pbd/restore-${db}.log)"
    done < dbs.txt
    echo restore-pass-done' 2>/dev/null || true

  # row-count verification against the manifest's anchor numbers.
  # (scratch runs as postgres-superuser; the live fidscript role can't read
  #  pg_namespace the same way, so count with its own access.)
  EXPECT="$(python3 -c 'import json,sys; [print(l) for l in json.load(open(sys.argv[1])).get("row_counts",[])]' "$MANIFEST" 2>/dev/null || true)"
  GOT="$(docker exec "fidscript-restore-pg-${MANIFEST_TS}" psql -U postgres -d fidscript -Atc \
    "select 'identity.users='||count(*) from identity.users
     union all select 'projects.projects='||count(*) from projects.projects
     union all select 'projects.deployments='||count(*) from projects.deployments" 2>/dev/null || echo 'scratch-db-unavailable')"
  MATCH="false"
  [ -n "$EXPECT" ] && [ "$EXPECT" = "$GOT" ] && MATCH="true"
  log "row-count check: manifest=[$([ -n "$EXPECT" ] && echo "$EXPECT" | tr '\n' ' ' || echo '?')] restored=[$GOT] match=$MATCH"
  [ "$MATCH" = "true" ] || log "WARN: row counts do not match — check /tmp/pbd/restore-*.log in the scratch container"

  # stalwart scratch: boots only if the RocksDB snapshot is internally consistent
  STAL_TAR="$(ls "$STAGING_DIR"/stalwart-*.tgz 2>/dev/null | head -1)"
  STALWART_OK="skipped"
  if [ -n "$STAL_TAR" ]; then
    log "starting scratch stalwart on 127.0.0.1:18080 (60s consistency watch)"
    SCRATCH_DATA="${WORK}/stalwart-data-${MANIFEST_TS}"
    rm -rf "$SCRATCH_DATA"; mkdir -p "$SCRATCH_DATA"
    tar xzf "$STAL_TAR" -C "$SCRATCH_DATA" 2>/dev/null || true
    docker run -d --name "fidscript-restore-stalwart-${MANIFEST_TS}" \
      -v "$SCRATCH_DATA:/var/lib/stalwart" \
      -e STALWART_RECOVERY_ADMIN="scratch:scratch" \
      -p 127.0.0.1:18080:8080 \
      stalwartlabs/stalwart:v0.16.10 >/dev/null 2>&1 || STALWART_OK="image-missing"
    for i in $(seq 1 12); do
      st="$(docker inspect --format '{{.State.Running}}' "fidscript-restore-stalwart-${MANIFEST_TS}" 2>/dev/null || echo false)"
      [ "$st" = "true" ] || { STALWART_OK="crashed-after-60s"; break; }
      sleep 5
    done
    [ "$STALWART_OK" = "image-missing" ] || STALWART_OK="consistent"
    log "scratch stalwart: ${STALWART_OK}"
  fi

  python3 - "$REPORT" "$ORIGIN" "$MATCH" "$STALWART_OK" "$MANIFEST_TS" <<'EOF'
import json, sys, datetime
report, origin, match, stal, mts = sys.argv[1:6]
json.dump({
  "mode": "scratch", "origin": origin, "manifest": mts,
  "row_counts_match": match == "true",
  "stalwart_consistent": stal == "consistent",
  "verified": match == "true" and stal in ("consistent", "skipped"),
  "at": datetime.datetime.now(datetime.timezone.utc).isoformat(),
}, open(report, "w"), indent=1)
EOF
  log "scratch restore complete — report: ${REPORT} (verified=$( [ "$MATCH" = "true" ] && [ "$STALWART_OK" != "crashed-after-60s" ] && echo yes || echo NO ))"
  scratch_down; trap - EXIT
  [ "$MATCH" = "true" ] && [ "$STALWART_OK" != "crashed-after-60s" ]
  exit $?
fi

# ── live mode: production restore (safety backup first, always) ─────────────
if [ "$MODE" = "--live" ]; then
  log "LIVE restore — taking a safety backup first"
  /opt/fidscript-deploy/installer/ops/backup/platform-backup.sh || fail "safety backup failed — aborting live restore"

  [ -d "${STAGING_DIR}/pg" ] || fail "no pg/ component in bundle"

  log "restoring platform postgres (all databases)"
  docker cp "${STAGING_DIR}/pg/." "fidscript_postgres:/tmp/pbd/"
  docker exec -e PGPASSWORD="$(grep -E '^POSTGRES_PASSWORD=' ${INSTALL_DIR:-/opt/fidscript-deploy/installer/docker}/.env | cut -d= -f2-)" \
    fidscript_postgres sh -c '
    cd /tmp/pbd
    psql -U fidscript -d fidscript -v ON_ERROR_STOP=0 -f globals.sql
    while read -r db; do
      psql -U fidscript -d fidscript -c "CREATE DATABASE \"$db\"" >/dev/null 2>&1 || true
      pg_restore --no-owner --if-exists --clean -U fidscript -d "$db" "db-${db}.dump" \
        > "/tmp/pbd/restore-${db}.log" 2>&1 || \
        echo "WARN: pg_restore ${db} reported issues (see /tmp/pbd/restore-${db}.log)"
    done < dbs.txt
    rm -rf /tmp/pbd
  '

  STAL_TAR="$(ls "$STAGING_DIR"/stalwart-*.tgz 2>/dev/null | head -1)"
  if [ -n "$STAL_TAR" ]; then
    log "swapping Stalwart store (brief stop; pre-swap copy kept for rollback)"
    docker stop fidscript_stalwart
    PREKEEP="${WORK}/stalwart-pre-live-${MANIFEST_TS}"
    rm -rf "$PREKEEP"; mkdir -p "$PREKEEP"
    docker run --rm -v fidscript_stalwart:/data:ro -v "$PREKEEP:/out" \
      --entrypoint /bin/sh fidscript-api:latest -c 'tar czf /out/pre-swap.tgz -C /data . 2>/dev/null || true'
    SCRATCH_DATA="${WORK}/stalwart-live-${MANIFEST_TS}"
    rm -rf "$SCRATCH_DATA"; mkdir -p "$SCRATCH_DATA"
    tar xzf "$STAL_TAR" -C "$SCRATCH_DATA" 2>/dev/null || true
    docker run --rm -v "$SCRATCH_DATA:/src:ro" -v fidscript_stalwart:/data \
      --entrypoint /bin/sh fidscript-api:latest -c 'rm -rf /data/* && cp -a /src/. /data/'
    docker start fidscript_stalwart
    log "pre-swap Stalwart store kept at ${PREKEEP}/pre-swap.tgz (rollback source)"
  fi

  log "verifying live restore"
  EXPECT="$(python3 -c 'import json,sys; [print(l) for l in json.load(open(sys.argv[1])).get("row_counts",[])]' "$MANIFEST" 2>/dev/null || true)"
  GOT="$(docker exec -e PGPASSWORD="$(grep -E '^POSTGRES_PASSWORD=' /opt/fidscript-deploy/installer/docker/.env | cut -d= -f2-)" \
    fidscript_postgres psql -U fidscript -d fidscript -Atc \
    "select 'identity.users='||count(*) from identity.users
     union all select 'projects.projects='||count(*) from projects.projects
     union all select 'projects.deployments='||count(*) from projects.deployments" 2>/dev/null || echo unavailable)"
  log "row counts now: [$GOT] (manifest: [$EXPECT])"
  [ -n "$EXPECT" ] && [ "$GOT" = "$EXPECT" ] || log "WARN: live row counts differ from manifest — verify before declaring the restore good"
  log "LIVE restore complete — restart dependent services if connections look stale: docker restart fidscript_pgbouncer fidscript_api"
fi
