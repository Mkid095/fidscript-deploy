#!/usr/bin/env bash
# install-backup.sh — install/refresh the platform backup + restore tooling.
# Idempotent. Installs scripts to /opt/fidscript-deploy/installer/ops/backup
# and enables the daily backup + weekly restore-drill timers.
set -euo pipefail
OPS_SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEST="/opt/fidscript-deploy/installer/ops/backup"
SUDO=""; [ "$(id -u)" != "0" ] && SUDO="sudo"

mkdir -p "$DEST"
[ "${OPS_SRC}" = "${DEST}" ] || {
  install -m 0755 "${OPS_SRC}/platform-backup.sh" "$DEST/platform-backup.sh"
  install -m 0755 "${OPS_SRC}/platform-restore.sh" "$DEST/platform-restore.sh"
  install -m 0755 "${OPS_SRC}/restore-test.sh"    "$DEST/restore-test.sh"
}
install -m 0755 "${OPS_SRC}/platform-backup.sh" "$DEST/platform-backup.sh" 2>/dev/null || true

# syntax gates
bash -n "$DEST/platform-backup.sh"; bash -n "$DEST/platform-restore.sh"; bash -n "$DEST/restore-test.sh"
echo "   scripts syntax-clean"

# unit files (from the repo checkout that was just installed)
for u in fidscript-backup-daily.service fidscript-backup-daily.timer \
         fidscript-restore-test.service fidscript-restore-test.timer; do
  ${SUDO} install -m 0644 "$DEST/$u" "/etc/systemd/system/$u"
done
${SUDO} systemctl daemon-reload
${SUDO} systemctl enable --now fidscript-backup-daily.timer fidscript-restore-test.timer
echo "== timers active:"
systemctl list-timers --no-pager | grep -E "fidscript-(backup|restore)" || true
