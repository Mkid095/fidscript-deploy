#!/usr/bin/env bash
# install-backup.sh — install/refresh the platform backup + restore tooling.
# Idempotent. Installs scripts to /opt/fidscript-deploy/installer/ops/backup
# and enables the daily backup + weekly restore-drill timers. The hourly
# Telegram-offsite timer is installed too, but only ENABLED once the
# credentials file (telegram.env, mode 600) is present — no silent
# uncredentialed runs.
set -euo pipefail
OPS_SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEST="/opt/fidscript-deploy/installer/ops/backup"
SUDO=""; [ "$(id -u)" != "0" ] && SUDO="sudo"

mkdir -p "$DEST"
[ "${OPS_SRC}" = "${DEST}" ] || {
  install -m 0755 "${OPS_SRC}/platform-backup.sh" "$DEST/platform-backup.sh"
  install -m 0755 "${OPS_SRC}/platform-restore.sh" "$DEST/platform-restore.sh"
  install -m 0755 "${OPS_SRC}/restore-test.sh"    "$DEST/restore-test.sh"
  [ -f "${OPS_SRC}/telegram-offsite.py" ]        && install -m 0755 "${OPS_SRC}/telegram-offsite.py" "$DEST/telegram-offsite.py"
  [ -f "${OPS_SRC}/telegram-offsite-restore.py" ] && install -m 0755 "${OPS_SRC}/telegram-offsite-restore.py" "$DEST/telegram-offsite-restore.py"
  [ -f "${OPS_SRC}/telegram.env.example" ]       && install -m 0644 "${OPS_SRC}/telegram.env.example" "$DEST/telegram.env.example"
  # unit templates: installed below from DEST, so they must reach it first
  for u in fidscript-backup-daily.service fidscript-backup-daily.timer \
           fidscript-restore-test.service fidscript-restore-test.timer \
           fidscript-backup-telegram.service fidscript-backup-telegram-hourly.timer; do
    [ -f "${OPS_SRC}/$u" ] && install -m 0644 "${OPS_SRC}/$u" "$DEST/$u"
  done
}
install -m 0755 "${OPS_SRC}/platform-backup.sh" "$DEST/platform-backup.sh" 2>/dev/null || true

# syntax gates
bash -n "$DEST/platform-backup.sh"; bash -n "$DEST/platform-restore.sh"; bash -n "$DEST/restore-test.sh"
[ -f "$DEST/telegram-offsite.py" ]        && python3 -m py_compile "$DEST/telegram-offsite.py"
[ -f "$DEST/telegram-offsite-restore.py" ] && python3 -m py_compile "$DEST/telegram-offsite-restore.py"
echo "   scripts syntax-clean"

# unit files (from the repo checkout that was just installed)
for u in fidscript-backup-daily.service fidscript-backup-daily.timer \
         fidscript-restore-test.service fidscript-restore-test.timer \
         fidscript-backup-telegram.service fidscript-backup-telegram-hourly.timer; do
  [ -f "$DEST/$u" ] || continue
  ${SUDO} install -m 0644 "$DEST/$u" "/etc/systemd/system/$u"
done
${SUDO} systemctl daemon-reload
${SUDO} systemctl enable --now fidscript-backup-daily.timer fidscript-restore-test.timer

# --- host-specific backup config (age key + rclone remote) ------------------
# A fresh install generates its own backup key inside the install tree; hosts
# with an existing key point HOME_BACKUP_AGE_KEY at it (never commit the key).
mkdir -p /opt/fidscript-deploy/.backup /opt/fidscript-deploy/ops
if [ ! -f /opt/fidscript-deploy/.backup/age.key ] && command -v age-keygen; then
  age-keygen -o /opt/fidscript-deploy/.backup/age.key 2>/dev/null
  chmod 0600 /opt/fidscript-deploy/.backup/age.key
  echo "   generated backup age key at /opt/fidscript-deploy/.backup/age.key (keep the public recipient + a cold copy of the key somewhere the host cannot reach)"
fi
if [ ! -f /opt/fidscript-deploy/ops/backup.env ]; then
  cat > /opt/fidscript-deploy/ops/backup.env <<'BEBOF'
# Host-specific backup overrides (mode 600). Uncomment as needed.
# FIDScript install tree key (default when unset):
#HOME_BACKUP_AGE_KEY=/opt/fidscript-deploy/.backup/age.key
# Existing key elsewhere (e.g. a pre-migration host):
#HOME_BACKUP_AGE_KEY=/root/.backup/age.key
#RCLONE_REMOTE=b2-offsite
#RCLONE_BUCKET=fidscript-instantdb-backups
BEBOF
  chmod 0600 /opt/fidscript-deploy/ops/backup.env
  echo "   created /opt/fidscript-deploy/ops/backup.env (mode 600)"
fi

$anchor
# Telegram offsite: the credentials live OUTSIDE git (mode 600, gitignored).
# Seed them from the example if absent; enable the hourly timer only once
# a token is present.
TG_ENV="$DEST/telegram.env"
if [ ! -f "$TG_ENV" ] && [ -f "$DEST/telegram.env.example" ]; then
  install -m 0600 "$DEST/telegram.env.example" "$TG_ENV"
  echo "   created $TG_ENV (mode 600) — fill in TELEGRAM_BOT_TOKEN to arm the hourly offsite"
fi
if [ -f "$TG_ENV" ] && grep -q '^TELEGRAM_BOT_TOKEN=.' "$TG_ENV"; then
  ${SUDO} systemctl enable --now fidscript-backup-telegram-hourly.timer
  echo "== hourly telegram offsite timer active:"
  systemctl list-timers --no-pager | grep -E "fidscript-backup-telegram" || true
else
  echo "== telegram offsite NOT armed (no TELEGRAM_BOT_TOKEN in $TG_ENV)"
fi

echo "== timers active:"
systemctl list-timers --no-pager | grep -E "fidscript-(backup|restore)" || true
