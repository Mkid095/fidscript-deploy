#!/usr/bin/env bash
# install-watchdog.sh — install/refresh the FIDScript platform watchdog +
# the loopback incoming-incident-webhook receiver.
#
# Idempotent: re-run after a repo update to refresh the scripts and re-
# render the units. Never touches containers, volumes, or the FIDScript
# API. A target whose containers are not installed on this host is
# skipped automatically by the watchdog itself (container-gated), so the
# same install works on a bare fidscript VPS and on the full fleet.
#
# Install location is fixed: /opt/fidscript-deploy/installer/ops/watchdog
# (the live checkout the rest of the platform runs from).
#
# Options:
#   --ops-dir DIR   runtime dir for state + channel spec + tuning env
#                   (default: /opt/fidscript-deploy/ops/watchdog; pass an
#                   existing dir to adopt a host that already runs the
#                   watchdog from elsewhere — its files are kept as-is)
#   --user USER     unit user (default: the invoking user when non-root,
#                   root otherwise)
#   --skip-systemd  refresh the installed files only; do not touch units
set -euo pipefail

OPS_SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEST="/opt/fidscript-deploy/installer/ops/watchdog"
OPS_DIR_DEFAULT="/opt/fidscript-deploy/ops/watchdog"
OPS_DIR="${OPS_DIR_DEFAULT}"
RUN_USER=""
SKIP_SYSTEMD=0

while [ $# -gt 0 ]; do
  case "$1" in
    --ops-dir)  OPS_DIR="${2:?--ops-dir needs a value}"; shift 2 ;;
    --user)     RUN_USER="${2:?--user needs a value}"; shift 2 ;;
    --skip-systemd) SKIP_SYSTEMD=1; shift ;;
    -h|--help)  grep '^# ' "$0" | sed 's/^# //'; exit 0 ;;
    *) echo "unknown flag: $1" >&2; exit 2 ;;
  esac
done

echo "== FIDScript watchdog install"
echo "   source: ${OPS_SRC}"
echo "   dest:   ${DEST}"
echo "   ops dir: ${OPS_DIR}"

command -v python3 >/dev/null || { echo "ERROR: python3 is required (stdlib only, no packages)"; exit 1; }
command -v docker   >/dev/null || echo "   note: docker not found — container targets will be skipped at runtime (space monitoring still works)"

[ "$(id -u)" = "0" ] || RUN_USER="$(id -un)"
[ -n "$RUN_USER" ] || RUN_USER="$(id -un)"
echo "   run user: ${RUN_USER}"

mkdir -p "${DEST}"
if [ "${OPS_SRC}" = "${DEST}" ]; then
  echo "   source == dest (repo installed in place) — refreshing unit only"
else
  install -m 0755 "${OPS_SRC}/fidscript-watchdog.py" "${DEST}/fidscript-watchdog.py"
  install -m 0755 "${OPS_SRC}/incoming-webhook-receiver.py" "${DEST}/incoming-webhook-receiver.py"
fi

# Syntax gate before touching the live units.
python3 -m py_compile "${DEST}/fidscript-watchdog.py"
python3 -m py_compile "${DEST}/incoming-webhook-receiver.py"
echo "   scripts compile clean"

# --- runtime dir: state + channel spec + tuning env ----------------------
mkdir -p "${OPS_DIR}"
SPEC_FILE="${OPS_DIR}/heads-up-recipients.json"
STATE_FILE="${OPS_DIR}/.instant-watchdog-state.json"
ENV_FILE="${OPS_DIR}/watchdog.env"

if [ ! -f "${SPEC_FILE}" ]; then
  if [ -f "${OPS_SRC}/heads-up-recipients.example.json" ]; then
    install -m 0600 "${OPS_SRC}/heads-up-recipients.example.json" "${SPEC_FILE}"
    echo "   created channel spec (example values) at ${SPEC_FILE} — fill in your recipients before alerts email anywhere"
  else
    echo "   no channel spec found; notifications run log-only until one exists"
  fi
fi

if [ ! -f "${ENV_FILE}" ]; then
  cat > "${ENV_FILE}" <<'ENVEOF'
# FIDScript watchdog tuning — overrides the built-in defaults (and the
# values baked into the systemd unit). Un-comment / edit to tune this host.
#
# Space thresholds (percent of used root fs):
#SPACE_DEGRADED_PCT=85
#SPACE_DOWN_PCT=90
#
# Branding for incident emails:
#FIDSCRIPT_LOGO_URL=https://your-platform.example/logo.png
#FIDSCRIPT_LOGO_URL=            # (empty = drop the logo from the email)
#
# Watch which containers (defaults target the production fleet; a fresh
# host without these simply skips those targets):
#FIDSCRIPT_PG_CONTAINER=self-hosting-postgres-1
#FIDSCRIPT_SERVER_CONTAINER=self-hosting-server-1
#FIDSCRIPT_VIV_API_CONTAINER=platform-api
#FIDSCRIPT_VIV_CONSOLE_CONTAINER=whatsapp-nextmavens
#FIDSCRIPT_EDGE_CONTAINER=whatsapp-edge
ENVEOF
  chmod 0600 "${ENV_FILE}"
  echo "   created tuning env at ${ENV_FILE}"
fi

# WhatsApp third-leg credentials, if this host uses them — created empty,
# mode 600; the leg only activates when the spec enables it AND the key
# is present. Never commit a filled-in copy to the repo.
VIV_ENV_FILE="${OPS_DIR}/viventure-ops.env"
if [ ! -f "${VIV_ENV_FILE}" ]; then
  cat > "${VIV_ENV_FILE}" <<'VIVEOF'
# VIVENTURE send credentials for the optional WhatsApp alert leg.
# Keys are instance-scoped and least-privilege (they only send messages).
# VIVENTURE_API_BASE=
# VIVENTURE_INSTANCE_PUBLIC_ID=
# VIVENTURE_INSTANCE_API_KEY=
# VIVENTURE_NOTIFY_NUMBERS=+15550000000
VIVEOF
  chmod 0600 "${VIV_ENV_FILE}"
fi

# Files created by root must be owned by the unit user.
if [ "$(id -u)" = "0" ]; then
  chown -R "${RUN_USER}" "${OPS_DIR}" 2>/dev/null || true
fi

[ "$SKIP_SYSTEMD" = "1" ] && { echo "== --skip-systemd: leaving systemd alone"; exit 0; }

# --- render the units -----------------------------------------------------
SUDO=""; [ "$(id -u)" != "0" ] && SUDO="sudo"
RUN_HOME="$(getent passwd "${RUN_USER}" 2>/dev/null | cut -d: -f6)"
[ -n "${RUN_HOME}" ] || RUN_HOME="/home/${RUN_USER}"

render_unit() {
  local in="$1" out="$2"
  local tpl tmp
  tpl="$(cat "${OPS_SRC}/${in}")"
  tpl="${tpl//@USER@/${RUN_USER}}"
  tpl="${tpl//@GROUP@/${RUN_USER}}"
  tpl="${tpl//@HOME@/${RUN_HOME}}"
  tpl="${tpl//@OPS_DIR@/${OPS_DIR}}"
  tpl="${tpl//@SPEC_FILE@/${SPEC_FILE}}"
  tpl="${tpl//@STATE_FILE@/${STATE_FILE}}"
  tpl="${tpl//@ENV_FILE@/${ENV_FILE}}"
  tpl="${tpl//@WATCHDOG_PY@/${DEST}/fidscript-watchdog.py}"
  tpl="${tpl//@RECEIVER_PY@/${DEST}/incoming-webhook-receiver.py}"
  tmp="$(mktemp)"
  printf '%s\n' "${tpl}" > "${tmp}"
  chmod 0644 "${tmp}"
  ${SUDO} install -m 0644 "${tmp}" "${out}"
  rm -f "${tmp}"
}

render_unit "fidscript-instant-watchdog.service.in"   "/etc/systemd/system/fidscript-instant-watchdog.service"
render_unit "fidscript-incoming-webhook.service.in"  "/etc/systemd/system/fidscript-incoming-webhook.service"
${SUDO} systemctl daemon-reload
${SUDO} systemctl enable fidscript-instant-watchdog.service fidscript-incoming-webhook.service
${SUDO} systemctl restart fidscript-instant-watchdog.service fidscript-incoming-webhook.service

sleep 2
echo "== unit status:"
systemctl is-active fidscript-instant-watchdog fidscript-incoming-webhook || true
echo
echo "== verify:"
echo "   journalctl -u fidscript-instant-watchdog -n 20"
echo "   curl -s http://127.0.0.1:4879/   (receiver liveness)"
echo "   edit ${SPEC_FILE} to route alerts (re-read on every send — no restart)"
