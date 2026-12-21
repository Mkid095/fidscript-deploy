#!/usr/bin/env bash
# One-shot: apply any pending Prisma migrations, then rewrite the stored
# first-level hostnames ({slug}.apps.{platform} -> {slug}.{platform}).
# Usage:  bash apps/api/scripts/run-migrate-first-level-hosts.sh
# Env:    DATABASE_URL, PLATFORM_DOMAIN
set -euo pipefail

cd "$(dirname "$0")/.."   # apps/api

echo "[run-migrate] prisma migrate deploy"
npx prisma migrate deploy --schema=prisma/schema.prisma

echo "[run-migrate] first-level hostname migration"
PLATFORM_DOMAIN="${PLATFORM_DOMAIN:-fidscript.com}" \
  npx tsx scripts/migrate-first-level-hosts.ts

echo "[run-migrate] done"
