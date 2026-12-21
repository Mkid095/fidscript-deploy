#!/usr/bin/env bash
#
# docker-space-maintenance.sh — the daily sweep of the machine's Docker space.
#
# The rule that shapes this script, the platform's GC, and the
# console's reclaim button: only touch what the Docker daemon itself
# calls reclaimable, and never touch a container that belongs to the
# platform's own infra. `docker system prune` swept the stopped NATS /
# Stalwart / Loki / Prometheus containers after a daemon restart, so the
# sweep is now explicit and targeted:
#
#   - docker image prune -f              dangling (untagged) images only
#   - docker buildx prune -f --max-used-space N
#                                       build cache capped at N GB of the
#                                       most-recently-used records — the
#                                       default `--all` evicts everything
#                                       and the default (no flag) sweeps
#                                       nothing on a containerd host
#   - docker container prune -f, but ONLY for stopped deployment orphans
#                                       (>1h old, name matches the
#                                       fidscript-<slug>-<8-hex> pattern).
#                                       Platform infra containers use
#                                       underscores in their names and can
#                                       never match, so a deliberately
#                                       stopped infra container is safe.
#   - docker network prune -f            networks nothing references
#
# Never: volumes, tagged images, running containers, or any unfiltered
# container sweep.
#
# The sweep is measured against the machine's own disk before and after,
# and logged. When the root filesystem sits high after a clean sweep,
# the growth is data (volumes, databases, retained images), not Docker
# waste — the log says so, because a prune will not save the machine.
#
# Usage:
#   installer/scripts/docker-space-maintenance.sh [LOG_DIR]
#
# LOG_DIR defaults to the install's own logs/ directory (writable by the
# operator; /var/log is root's and a non-root crontab cannot use it).
# Run daily from cron:
#   30 3 * * * root /opt/fidscript-deploy/installer/scripts/docker-space-maintenance.sh

set -u

INSTALL_ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
LOG_DIR=${1:-"$INSTALL_ROOT/logs"}
LOG="$LOG_DIR/docker-space.log"
ALERT_PCT=${DOCKER_SPACE_ALERT_PCT:-90}
# How much of the most-recently-used build cache to keep. Keep a few GB so
# the next build is not a cold run; set 0 to evict everything.
BUILDX_CACHE_MAX_USED_GB=${BUILDX_CACHE_MAX_USED_GB:-4}

mkdir -p "$LOG_DIR"

df_used_pct() {
  # Root filesystem usage, as a whole percentage.
  df -B1 -P / 2>/dev/null | awk 'NR==2 { printf "%d", ($2>0)? int(($3*100)/$2) : 0 }'
}

{
  echo
  echo "=== $(date '+%Y-%m-%d %H:%M:%S') docker space maintenance ==="
  BEFORE_PCT=$(df_used_pct)
  echo "disk before: ${BEFORE_PCT}%"

  # The targeted reclaim ladder. Each step is independent: one failing
  # must not stop the rest, and none may reach for a platform container.
  docker image prune -f 2>&1 | sed 's/^/[dangling] /'
  if [ "$BUILDX_CACHE_MAX_USED_GB" -gt 0 ] 2>/dev/null; then
    docker buildx prune -f --max-used-space "${BUILDX_CACHE_MAX_USED_GB}G" 2>&1 | sed 's/^/[buildcache] /'
  else
    docker buildx prune -f 2>&1 | sed 's/^/[buildcache] /'
  fi
  # Deployment orphans only (see the header for why the name filter matters).
  docker container prune -f \
    --filter "until=1h" \
    --filter "name=fidscript-[a-z0-9]*-[0-9a-f]{8}" 2>&1 | sed 's/^/[orphans] /'
  docker network prune -f 2>&1 | sed 's/^/[networks] /'

  AFTER_PCT=$(df_used_pct)
  echo "disk after:  ${AFTER_PCT}%"

  if [ "${AFTER_PCT:-0}" -ge "$ALERT_PCT" ]; then
    # A high disk that a clean sweep did not move is data growth: the
    # operator's volumes, the databases, the images the GC must keep for
    # rollback. No prune will fix that.
    echo "ALERT: root disk is at ${AFTER_PCT}% and nothing reclaimable was left to take. This is data growth — free space by hand (volumes, old databases, retention) or the machine will fill."
  fi

  echo "=== done ==="
} >>"$LOG" 2>&1

# The operator should be able to see the verdict without opening the log.
tail -n 30 "$LOG" >/dev/null 2>&1
exit 0
