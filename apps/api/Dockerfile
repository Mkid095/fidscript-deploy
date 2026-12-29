# syntax=docker/dockerfile:1
#
# FIDScript Deploy — API (NestJS)
# Build context MUST be the monorepo root:
#   docker build -f apps/api/Dockerfile -t fidscript-api .
#
# Architecture:
#   build stage  — pnpm install, prisma generate, tsc, pnpm deploy
#   runtime stage — self-contained deployment from pnpm deploy output
#
# Why pnpm deploy?
#   The monorepo uses pnpm workspaces with workspace:* dependencies.
#   Copying the build-stage node_modules (pnpm symlinks) to a runtime stage
#   breaks relative symlinks for private-hoisted packages (@nestjs/*).
#   pnpm deploy creates a flat, self-contained tree with all packages at
#   top-level — no pnpm symlinks, no relative path breakage.

FROM node:20-bookworm-slim AS build
RUN apt-get update -y && apt-get install -y openssl libssl-dev curl git python3 make g++
# python3 + make + g++: pnpm cold-cache installs compile optional native
# modules (ssh2, cpu-features) whose postinstall gyp scripts need a toolchain.
# Without them a cache eviction mid-incident turns every rebuild into a
# hard failure.
RUN corepack enable && corepack prepare pnpm@9.0.0 --activate
WORKDIR /app

# Layer 1: manifests (cached longest)
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc* ./
COPY apps/api/package.json ./apps/api/

# Layer 2: workspace packages source
COPY packages/ ./packages/

# The shared build scripts. The packages' build runs
# scripts/fix-extensions.mjs — every published package is ESM, and Node
# needs the .js extension on every relative import.
COPY scripts/ ./scripts/

# Layer 3: API source, schema, TypeScript config, and build helpers
COPY apps/api/src/ ./apps/api/src/
COPY apps/api/prisma/ ./apps/api/prisma/
COPY apps/api/tsconfig.json ./apps/api/
COPY apps/api/resolve-aliases.js ./apps/api/resolve-aliases.js
COPY tsconfig.base.json ./

# Layer 4: install dependencies
RUN pnpm install --no-frozen-lockfile

# Layer 4b: build the workspace packages the api compiles against.
#
# Their `dist` is gitignored, so a fresh clone has no types for the api's
# tsc to resolve — without this the build fails with "Cannot find module
# '@fidscript-deploy/events'". It only ever worked because the packages
# happened to have been built in the working tree already.
RUN pnpm --filter @fidscript-deploy/types build && \
    pnpm --filter @fidscript-deploy/events build

# Layer 5: generate Prisma Client
RUN cd apps/api && pnpm exec prisma generate

# Layer 6: compile TypeScript
RUN pnpm exec tsc -p apps/api/tsconfig.json

# Layer 6b: resolve @/ path aliases in compiled output using tsc-alias
RUN cd /app && node node_modules/.pnpm/tsc-alias@1.9.2/node_modules/tsc-alias/dist/bin/index.js -p apps/api/tsconfig.json

# Layer 7: seed.ts is NOT in tsc's include (apps/api/src/**), so it never gets compiled.
# The entrypoint runs "tsx prisma/seed.ts" from /app, so we copy seed.ts there.
# Also copy the schema so "prisma generate" works at runtime.
COPY apps/api/prisma/schema.prisma ./prisma/schema.prisma
COPY apps/api/prisma/seed.ts ./prisma/seed.ts

# Layer 8: create self-contained production deployment
# pnpm deploy produces /app/deploy with a flat node_modules/ (no relative symlinks)
RUN cd /app && pnpm deploy --filter @fidscript/api --prod /app/deploy

FROM node:20-bookworm-slim AS runtime

# Install Docker CLI for deployment worker (docker build, buildx via docker.sock)
#
# git and unzip are not optional: the deployment engine clones the operator's
# repository and unpacks the archives they upload, and the runtime image had
# neither. Every git deployment failed with "git: not found" and every .zip
# with "unzip: not found" — the engine could not deploy anything.
#
# postgresql-client-16 (PGDG) — not the bookworm-default 15: pg_dump refuses
# to read a server a major version ahead, and the platform pins
# postgres:16. If the compose pin moves to a newer major, this line moves
# with it.
RUN apt-get update -y && apt-get install -y ca-certificates curl gnupg git unzip && \
    install -m 0755 -d /etc/apt/keyrings && \
    curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc | gpg --dearmor -o /etc/apt/keyrings/postgresql.gpg && \
    chmod a+r /etc/apt/keyrings/postgresql.gpg && \
    echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/postgresql.gpg] http://apt.postgresql.org/pub/repos/apt $(. /etc/os-release && echo "$VERSION_CODENAME")-pgdg main" > /etc/apt/sources.list.d/pgdg.list && \
    curl -fsSL https://download.docker.com/linux/debian/gpg | gpg --dearmor -o /etc/apt/keyrings/docker.gpg && \
    chmod a+r /etc/apt/keyrings/docker.gpg && \
    echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/debian $(. /etc/os-release && echo "$VERSION_CODENAME") stable" > /etc/apt/sources.list.d/docker.list && \
    apt-get update -y && apt-get install -y openssl curl docker-ce-cli docker-buildx-plugin docker-compose-plugin apache2-utils postgresql-client-16 && \
    apt-get clean && rm -rf /var/lib/apt/lists/*

# apache2-utils is here for htpasswd: the platform installs an application
# by running the installer's OWN scripts, and an add-on whose secret is a
# basic-auth password needs a real bcrypt hash. The image has neither
# python3 nor htpasswd, so the install died with "command not found" the
# first time an application was installed from the Applications screen.

# apache2-utils is here for htpasswd: the platform installs an application
# by running the installer's OWN scripts, and an add-on whose secret is a
# basic-auth password needs a real bcrypt hash. The image has neither
# python3 nor htpasswd, so the install died with "command not found" the
# first time an application was installed from the Applications screen.

# Install Prisma CLI globally — used at container startup for migrate + db seed + generate.
# Install tsx globally to run seed.ts (TypeScript seed file, not compiled to JS).
RUN npm install -g prisma@5.22.0 tsx@4.21.0

WORKDIR /app

# Copy the self-contained deployment produced by pnpm deploy
COPY --from=build /app/deploy/ ./

# Generate Prisma Client runtime artifacts in the deployment directory.
# pnpm deploy copies @prisma/client as a stub (no .prisma/client/ inside), but
# the compiled app imports Role from '@prisma/client'. Running 'prisma generate'
# here (after the schema is copied) writes the real .prisma/client/ to
# /app/node_modules/@prisma/client/ — replacing the stub with a working copy.
RUN prisma generate --schema=prisma/schema.prisma

# The build workspace clones whatever it is pointed at — including
# repositories mounted on the host whose owner is not the user the api
# runs as. Git refuses those ("dubious ownership") unless the repository
# is marked safe, and per-invocation `-c` is deliberately ignored for
# this setting. The system config is where it takes hold.
RUN git config --system --add safe.directory '*'

# Copy entrypoint from installer (DO NOT copy entire installer directory)
COPY installer/docker/api-entrypoint.sh /usr/local/bin/api-entrypoint.sh
RUN chmod +x /usr/local/bin/api-entrypoint.sh

ENTRYPOINT ["/usr/local/bin/api-entrypoint.sh"]
