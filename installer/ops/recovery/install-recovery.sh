#!/usr/bin/env bash
# install-recovery.sh — install/refresh the host-level recovery controller.
#
# Idempotent: re-running after a repo update refreshes the script + config,
# re-enables the unit and restarts it. Never touches containers, volumes,
# or the FIDScript API.
#
# Install location is fixed: /opt/fidscript-deploy/installer/ops/recovery
# (the live checkout the rest of the platform runs from).
set -euo pipefail

OPS_SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEST="/opt/fidscript-deploy/installer/ops/recovery"

echo "== FIDScript recovery controller install"
echo "   source: ${OPS_SRC}"
echo "   dest:   ${DEST}"

command -v python3 >/dev/null || { echo "ERROR: python3 is required (stdlib only, no packages)"; exit 1; }

mkdir -p "${DEST}" /opt/fidscript-deploy/ops
if [ "${OPS_SRC}" = "${DEST}" ]; then
  echo "   source == dest (repo already installed in place) — refreshing unit only"
else
  install -m 0755 "${OPS_SRC}/recovery.py" "${DEST}/recovery.py"
  install -m 0644 "${OPS_SRC}/services.json" "${DEST}/services.json"
  install -m 0644 "${OPS_SRC}/fidscript-recovery.service" "${DEST}/fidscript-recovery.service"
  [ -f "${OPS_SRC}/README.md" ] && install -m 0644 "${OPS_SRC}/README.md" "${DEST}/README.md"
fi

# Syntax gate before touching the live unit.
python3 -m py_compile "${DEST}/recovery.py"
echo "   recovery.py compiles clean"

# The systemd install is the only root part; everything else runs as the
# installer user. On a passwordless-sudo host this is transparent.
SUDO=""
[ "$(id -u)" != "0" ] && SUDO="sudo"
${SUDO} install -m 0644 "${DEST}/fidscript-recovery.service" /etc/systemd/system/fidscript-recovery.service
${SUDO} systemctl daemon-reload
${SUDO} systemctl enable fidscript-recovery.service
${SUDO} systemctl restart fidscript-recovery.service

sleep 2
if systemctl is-active --quiet fidscript-recovery; then
  echo "== fidscript-recovery is running (first tick within 60s; log: /opt/fidscript-deploy/ops/recovery.log)"
else
  echo "== fidscript-recovery FAILED to start — journal excerpt:"
  journalctl -u fidscript-recovery --no-pager -n 20 || true
  exit 1
fi

echo "== verify: journalctl -u fidscript-recovery -n 20; ${DEST}/recovery.py status"
echo "== boot orchestration on next host reboot runs automatically; manual pass: systemctl start fidscript-recovery && /opt/fidscript-deploy/installer/ops/recovery/recovery.py status"
