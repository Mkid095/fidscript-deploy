#!/usr/bin/env bash
#
# restore-test.sh — the weekly automated restoration drill.
# Pulls the NEWEST off-server bundle (or uses the newest local staging),
# runs platform-restore.sh --scratch against it, and records the verdict.
# A GREEN report here is the proof that the backups are actually usable.
#
# Exits 0 on a verified restore, 1 otherwise (the timer's OnFailure + the
# recovery controller's alert path both watch the exit code).

set -euo pipefail

OPS_DIR="/opt/fidscript-deploy/ops"
RESTORE="/opt/fidscript-deploy/installer/ops/backup/platform-restore.sh"

# Prefer the freshest LOCAL bundle (no B2 dependency for the drill); fall
# back to the B2 newest when local staging is empty (e.g. fresh host).
LOCAL=""
if [ -d "$OPS_DIR/backup" ]; then
  LOCAL="$(ls -1dt "$OPS_DIR"/backup/run-* 2>/dev/null | head -1 || true)"
fi

if [ -n "$LOCAL" ] && [ -f "$LOCAL/manifest.json" ]; then
  echo "restore-test: using local staging $LOCAL"
  "$RESTORE" --scratch "$LOCAL"
else
  echo "restore-test: using newest B2 bundle"
  "$RESTORE" --scratch
fi

cat "$OPS_DIR/restore-report.json"
python3 - "$OPS_DIR/restore-report.json" <<'EOF'
import json, sys
r = json.load(open(sys.argv[1]))
ok = r.get("verified")
print("restore-test verdict:", "VERIFIED" if ok else "FAILED")
sys.exit(0 if ok else 1)
EOF
