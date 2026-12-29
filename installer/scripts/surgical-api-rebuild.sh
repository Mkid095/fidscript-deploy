#!/usr/bin/env bash
#
# surgical-api-rebuild.sh — rebuild fidscript-api:latest from a CLEAN tree +
# exactly the reliability fixes, then recreate the API container.
#
# What goes in (and nothing else — the WIP email wave stays out):
#   base:   the source-of-truth repo's HEAD commit (clean, committed code)
#   + apps/api/src/modules/system/{system.service.ts, space-guard.service.ts,
#       docker-space.service.ts}          (the async exec wrappers + space
#                                         guard: the event-loop-wedge fix)
#   + apps/api/src/modules/deployments/runner/build-governor.service.ts
#   + apps/api/src/modules/deployments/runner/build-runner.service.ts
#   + apps/api/src/modules/deployments/deployments.module.ts            (the
#                                         build governor, wired in)
#
# Run it ONLY when no build is in flight (recreating the API kills the
# in-flight build orchestration; the queue re-drives it). The docker build
# itself is CPU-heavy — do it in a quiet window.
set -euo pipefail

SRC="/home/ken/projects/apps/fidscript-deploy"          # source-of-truth checkout
BUILD="/tmp/fidscript-api-surgical-$(date -u +%Y%m%d%H%M)"
IMAGES="fidscript-api:latest"

echo "== surgical API rebuild"
echo "   base commit: $(git -C "$SRC" rev-parse --short HEAD)"

# Clean base: a fresh checkout of HEAD (no working-tree contamination).
git -C "$SRC" worktree add --detach "$BUILD" HEAD
trap 'git -C "$SRC" worktree remove --force "$BUILD" 2>/dev/null || true' EXIT

# The reliability fixes, taken from the working tree.
# The two spec files are required too: the image's tsc gate type-checks
# specs, and the HEAD specs are out of sync with the async/7-arg production
# code (docker-space spec accessed SpaceReport synchronously; build-runner
# spec called the old 6-arg constructor).
FILES=(
  "apps/api/src/modules/system/system.service.ts"
  "apps/api/src/modules/system/space-guard.service.ts"
  "apps/api/src/modules/system/docker-space.service.ts"
  "apps/api/src/modules/system/docker-space.service.spec.ts"
  "apps/api/src/modules/deployments/runner/build-governor.service.ts"
  "apps/api/src/modules/deployments/runner/build-runner.service.ts"
  "apps/api/src/modules/deployments/runner/build-runner.service.spec.ts"
  "apps/api/src/modules/deployments/deployments.module.ts"
)
for f in "${FILES[@]}"; do
  [ -f "$SRC/$f" ] || { echo "MISSING working-tree file: $f"; exit 1; }
  cp "$SRC/$f" "$BUILD/$f"
done
echo "   applied $(echo "${FILES[*]}" | wc -w) reliability files"

# Build (the repo-root Dockerfile builds the platform images; the API is
# apps/api/Dockerfile in this tree).
docker build -f "$BUILD/apps/api/Dockerfile" -t "$IMAGES" "$BUILD" \
  || { echo "BUILD FAILED — the running image is untouched"; exit 1; }

echo "== build OK — recreating fidscript_api"
cd /opt/fidscript-deploy/installer/docker
docker compose -f docker-compose.yml up -d --force-recreate api

# Give it its boot window, then verify. On the live host the public 3001
# publish was removed at the 2026-12-29 tunnel cutover, so probe through the
# container's own listener instead of the host port.
for i in $(seq 1 40); do
  sleep 10
  code="$(docker exec fidscript_api node -e "require('http').get('http://127.0.0.1:3001/api/v1/health/live',r=>{console.log(r.statusCode);process.exit(0)}).on('error',()=>{console.log('000')})" 2>/dev/null || true)"
  [ "$code" = "200" ] && { echo "== fidscript_api is live (health 200)"; exit 0; }
done
echo "== fidscript_api did not answer health/live in 400s — check: docker logs fidscript_api"
exit 1
