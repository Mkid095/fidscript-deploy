# FIDScript — Full Platform Audit
**Date:** 2026-12-02 · **Scope:** whole repository at `/home/ken/projects/apps/fidscript-deploy` (HEAD `0c19f60` + uncommitted changes) · **Mode:** audit only — no files modified by this work

---

## A. Executive Summary

**What FIDScript is today.** A pnpm monorepo containing one platform with:

- **5 workspace apps**: `@fidscript-deploy/api` (NestJS 10 + Prisma 5 + Postgres, 35 modules, 116 models across 17 schemas), `@fidscript/console` (Next.js 15 admin/dashboard, same-origin API proxy), `@fidscript/webmail` (Next.js Stalwart JMAP webmail, standalone), `@fidscript-deploy/cli` + `@fidscript-deploy/mcp-server` (published npm tools over the platform SDK), and 5 shared packages (`sdk`, `types`, `events`, `ui`, `eslint-config`).
- **5 add-on stacks** under `applications/` (each an `addon.yml` manifest + compose fragment merged into the core compose project by `installer/scripts/addons.sh`): `instant` (InstantDB BaaS), `whatsapp` (Evolution API + management layer), `package-manager` (Verdaccio npm + Maven), `app-runtime` (Docker image registry), `observability` (Prometheus/Grafana/Loki/cAdvisor).
- **Core infrastructure** in `installer/docker/docker-compose.yml`: traefik (edge, ACME + docker provider via TCP docker-proxy), postgres:16, pgbouncer, redis:7, nats:2.10, minio/rustfs, stalwart (MTA/JMAP), api, dashboard.
- **External product boundary**: `apps/whatsapp-api` (the "Viventure" WhatsApp management layer) is deliberately excluded from the pnpm workspace and built from a *separate* repo; a second, older generation of product stacks (`self-hosting` = InstantDB upstream project, `next-mavens-evolution-api`, `nextmavens-registry`, `whatsapp-nextmavens`) coexists on the live host and the codebase carries dual container-name aliases for every one of them.

**Overall architectural condition.** The *runtime* architecture is genuinely modular and well-designed: add-ons are declarative (`addon.yml`), installed on demand through one installer, discovered by the API, and routed by Traefik. But the *bootstrap* is broken on a fresh machine, the *domain/URL story* is a patchwork of env vars with inconsistent hardcoded fallbacks, and *app identity* is inferred from container names rather than recorded. The repo is mid-migration (the large refactor `3796679` deleted `installer/config/`, the old `installer/addons/` tree, all CI workflows, and the root `.env`), and several runtime consumers still reference the deleted paths.

**Main installation challenges (fresh Ubuntu VPS, today):**

1. **F2 — no database schema on fresh install.** `apps/api/Dockerfile:66-67` copies only `prisma/schema.prisma` + `seed.ts` into the image, not `prisma/migrations/`. `prisma migrate deploy` is a no-op on a fresh DB; the entrypoint seed then fails (tables missing), and the API boots with no schema. Admin login impossible until the operator patches the image or runs `prisma db push` manually.
2. **F3 — host-absolute build context.** `installer/docker/docker-compose.yml:613-615` builds the dashboard with `context: /home/ken/projects/apps/fidscript-deploy` — the author's laptop path. `docker compose up --build` fails on any other VPS.
3. **F4 — deleted config still mounted.** `installer/config/nats-server.conf`, `installer/config/stalwart/config.json`, `installer/config/services.tsv` were deleted in `3796679` but are still referenced: nats crash-loops on an auto-created empty mount, Stalwart fails hard (`create_host_path: false`), and every DNS-publishing path (wizard DNS step, `application-services.reader.ts`, `dns.sh`) silently returns nothing.
4. **F1 — dead addon-apply block.** `install.sh:512` references an undefined `INSTALLER_DIR`; under `set -u` it crashes, and no path ever writes `FIDScript_ADDONS=` into the generated `.env`, so the block is dead either way.
5. **F5 — static Traefik config never rewritten by `install.sh`.** The committed `installer/docker/traefik/traefik.yml` (ACME email `admin@fidscript.com`, no docker provider) is what a fresh install runs; only the manual `setup-wizard.sh` writes the correct one.

**Biggest blockers to independent self-hosting** (full list in §M):

- The three broken-bootstrap defects above (F2/F3/F4) — a fresh install cannot complete unmodified.
- **Committed live credentials** in tracked files: `apps/webmail/.env.example` (real Stalwart admin user `kennedygithinjioffice@gmail.com` + password, redacted here but in the file), `applications/whatsapp/whatsapp-api.env.example:~131` (a concrete 48-hex Evolution `AUTHENTICATION_API_KEY`), `applications/observability/docker-compose.addon.yml:166` (real Gmail as `GF_SECURITY_ADMIN_USER`), plus `docs/HANDOVER.md`.
- **Hardcoded vendor-domain defaults** that silently point a self-hosted instance at our infrastructure: `https://registry.fidscript.com` (console ×3 constants, CLI default, generated `.npmrc` in user builds at `node-buildpack.provider.ts:359`), `deploy.fidscript.com` / `fidscript.com` / `apps.local` fallbacks scattered across ~40 API files (three *different* default values for the same `PLATFORM_DOMAIN` var), `provisioning.service.ts:59-68` (hardcoded `slug.deploy.fidscript.com` with no env override at all), Cloudinary account `dfp7uhzy3` in email HTML, and a hardcoded SHA-256 hash of a known Stalwart dev password (`stalwart-email.provider.ts:128-129`).
- **App identity is heuristic**: no `Application`/`Addon` DB model; the catalogue is `installer/.env` lines + `docker ps` container-name matching (`application-runtime.service.ts:13-19`), and the manifest reader still looks in the deleted `installer/addons/` directory (`application-manifest.reader.ts:29`), so the API-side add-on catalogue is empty on any host.

---

## B. Complete Application Inventory

### B1. Workspace applications (`pnpm-workspace.yaml` → `apps/*`, `packages/*`, `scripts/*`)

| # | App | Internal ID | Location | Type | Purpose | Entry / tech | DB | Key deps (other apps) | Config (env) | Domain req. | Install status today | Health signal |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | **FIDScript API** | `platform-api` | `apps/api/` | Core backend (NestJS 10, 35 modules) | Control plane: auth/orgs, projects, deployments (Docker build/run engine), DNS, email, storage, functions, queues, cron, realtime, monitoring, logging, marketplace, instant provisioning, MCP key mgmt | `src/main.ts`; Prisma 5 / Postgres 17 schemas; dockerode builds via docker.sock | Postgres (116 models, 17 schemas) | pgbouncer, redis, nats, minio/rustfs, stalwart; add-on stacks via shared networks | ~90 vars, see §E | none (served under platform domain `/api`, `api.`) | built into `fidscript-api:latest` by core compose; schema gap F2 | `GET /api/v1/health[/live/ready/email]` (public), `GET /metrics` |
| 2 | **Console / Dashboard** | `platform-console` | `apps/console/` | Core frontend (Next.js 15.5.4, standalone) | Operator UI: platform overview, projects, deployments, CLI/MCP access, app & integration settings; browser→API via same-origin proxy `/console/api/v1` | `src/app/layout.tsx`; Dockerfile → `fidscript-console:latest` (F3 build-context defect) | none (reads API) | API (runtime env chain `API_INTERNAL_URL ?? NEXT_PUBLIC_API_URL ?? http://localhost:3001`, 4 copies); prometheus/loki internal URLs | `NEXT_PUBLIC_API_URL` (build-arg), `NEXT_PUBLIC_PLATFORM_DOMAIN`, `NEXT_PUBLIC_WEBMAIL_URL`, `NEXT_PUBLIC_INSTANT_APP_ID` | apex or `app.` | baked at build; F3 blocks fresh VPS | UI-level only |
| 3 | **Webmail** | `webmail` | `apps/webmail/` | Standalone app (Next.js 15 + Prisma/SQLite) | Webmail client + admin (DNS/TLS/blocklist health, abuse limits, SSO from platform) | `apps/webmail/Dockerfile` → `fidscript-webmail:latest`; runs as host process (`.env.webmail`) or container | SQLite (`/data/webmail.db`) | Stalwart JMAP/admin; platform SSO secret shared with API (`WEBMAIL_SSO_SECRET`) | `STALWART_*`, `WEBMAIL_*` | `webmail.` (deep-linked by API/console with hardcoded `https://webmail.fidscript.com` fallbacks) | host-process on live VPS | `GET /api/health` (admin page) |
| 4 | **CLI** | `fidscript-cli` | `apps/cli/` | Published npm tool (`@fidscript-deploy/cli`, bin `fidscript`) | Operator/developer CLI over the platform SDK | `src/bin/fidscript.ts`; commander + SDK | none | API (`FIDScript_API_URL`, no default); Verdaccio (`DEFAULT_REGISTRY_URL = https://registry.fidscript.com`, overridable) | n/a (user-machine) | n/a | n/a (installed on user machines) | n/a |
| 5 | **MCP server** | `mcp-server` | `apps/mcp-server/` | Published npm tool (`@fidscript-deploy/mcp-server`, bin `fidscript-mcp`) | Exposes the platform as MCP tools (projects, deployments, email, monitoring, AI, instant, registry…) with per-call scope re-validation | `src/index.ts` (stdio, `@modelcontextprotocol/sdk`) | none | API (`FIDSCRIPT_API_URL \|\| http://localhost:3001` — duplicated in 9 files; `FIDSCRIPT_API_KEY` required) | n/a | n/a | n/a | n/a |
| 6 | **SDK** | `platform-sdk` | `packages/sdk/` | Published npm library | `createFidscript({apiKey, baseURL})` — 25 typed modules; `baseURL` is **required, no default** (deliberate); realtime via socket.io on the same base | `src/index.ts` | n/a | the API | n/a | n/a | published to `https://registry.fidscript.com` | n/a | n/a |
| 7 | **Types / Events / UI / ESLint** | `*-shared` | `packages/{types,events,ui,eslint-config}/` | Shared packages | TS contracts + event registry; event-name union + payload validation; React component kit; shared lint config | — | n/a | consumed by API/SDK/MCP | n/a | n/a | workspace only | n/a | n/a |

### B2. Add-on stacks (`applications/`, discovered by `addons.sh`, installed on demand)

| # | Add-on | Location | Services (container names) | Networks | Own data stores | Needs core services? | Public hosts (via `products.yml` / `application-urls.ts`) |
|---|---|---|---|---|---|---|---|
| 8 | **Instant BaaS** | `applications/instant/` | `fidscript_instant_postgres` (pg17 logical), `fidscript_instant_storage` (rustfs S3), `fidscript_instant_init` (one-shot bucket creator), `fidscript_instant_server` (:8888), `fidscript_instant_console` (:3000), `fidscript_instant_maven` (caddy :8081) | external `fidscript-instant` (API joins it) | own postgres + S3; **fully self-contained** | no | `instant.`, `apiinstant.`, `realtime.`, `cliinstant.`, `instantmcp.` |
| 9 | **WhatsApp platform** | `applications/whatsapp/` | `fidscript_whatsapp_postgres`, `fidscript_whatsapp_redis`, `fidscript_evolution_api` (evoapicloud/evolution-api, :8080), `fidscript_whatsapp_storage` (rustfs, default creds `minioadmin`), `fidscript_whatsapp_frontend` (nginx :8090), `fidscript_whatsapp_api` (management layer, profile `management`, :3099, image from the *other* repo) | `fidscript-whatsapp`; frontend+management also on `fidscript-deployment` | own postgres/redis/S3 | SaaS nginx routes proxy to `fidscript_api:3001` (needs API up; no `depends_on`) | `whatsapp.` (nginx routes SaaS→API, channels→Evolution) |
| 10 | **Package manager** | `applications/package-manager/` | `fidscript_npm_registry_init` (one-shot), `fidscript_npm_registry` (verdaccio 6.10.5, internal :4873 + :2019), `fidscript_maven_repository` (caddy :8081) | `fidscript-deployment` | own volume; htpasswd secret | no (API mutates its `config.yaml` through an rw bind and restarts it — §G.9) | `registry.`, `maven.` |
| 11 | **App runtime (image registry)** | `applications/app-runtime/` | `fidscript_registry` (registry:2, internal :5000, htpasswd) | `fidscript-deployment` | own volume | no — the API's build engine pushes images here (`image-registry.service.ts:11` default `fidscript_registry:5000`) | none (internal) |
| 12 | **Observability** | `applications/observability/` | `fidscript_prometheus` (v2.53.0), `fidscript_cadvisor` (:8082 host), `fidscript_postgres_exporter`, `fidscript_loki` (3.1.1), `fidscript_promtail`, `fidscript_grafana` (11.4.0) | `fidscript-deployment` | filesystem | postgres-exporter needs core postgres | `prometheus.`, `grafana.`, `loki.` (traefik labels) |

### B3. Infrastructure / cross-cutting (not apps, but components)

- **traefik** (`fidscript_traefik`, pinned `10.0.8.3` on `fidscript-mail`) — edge router, ACME (HTTP + DNS-01 via `cf_api_token`), docker provider through **docker-proxy** (`fidscript_docker_tcp`, node:20 container proxying the docker API over TCP 2375 — the only sanctioned socket access), static IP `10.0.8.3` because of a start-order race (compose comments :76-81).
- **postgres 16 / pgbouncer 1.15** (uid-70 userlist file, `auth_type=trust` mismatch noted), **redis 7**, **nats 2.10** (JetStream events + queues; degrades to local EventEmitter / Prisma-only if down), **minio/rustfs** (S3 object storage, default creds `minioadmin`).
- **stalwart v0.16.10** (pinned) — MTA + JMAP + IMAP; static IP `10.0.8.2`; ports 25/465/993 host, JMAP/admin loopback 127.0.0.1:8090/8091.
- **Installer** — `installer/scripts/*` (install.sh, setup-wizard.sh, addons.sh, cloudflare.sh, dns.sh, configure-firewall.sh, health-check.sh, docker-space-maintenance.sh, rotate-jwt-secret.sh, sync-deployment.sh), `installer/docker/*` (compose, entrypoint, pgbouncer.ini, traefik dirs), secrets in `installer/docker/secrets/` (generated, git-ignored).
- **Background maintenance** — SpaceGuardService + docker-space-maintenance.sh cron, DeploymentGcService (6h), deployment teardown sweep (1h), domain reconciliation (60s verify / 6h SSL expiry), log shipper, registry sync (15m), platform backup cron (02:00 UTC + weekly verify, Redis-locked, encrypted via AES-256-GCM, `scripts/decrypt-backup.mjs` for restore).
- **External-world products on the live host (NOT installable from this repo)**: `self-hosting` (InstantDB upstream fork at `github.com/Mkid095/instant`, compose project = directory name → `self-hosting-server-1` etc.), `next-mavens-evolution-api` (legacy Evolution stack), `nextmavens-registry` (the live Verdaccio), `whatsapp-nextmavens` (legacy WhatsApp console). The repo's compose declares these networks as **external** and the code carries name aliases for them — see §G.
- **Deleted / vestigial**: `.github/workflows/` empty (all 3 workflows deleted in `3796679` — no CI/CD today), `apps/api/dist/**` stale build output checked into the worktree, `apps/whatsapp-api` excluded from the workspace (source lives in the other repo).

---

## C. Repository Architecture (directories & responsibilities)

```
fidscript-deploy/
├─ apps/
│  ├─ api/            NestJS control plane (src/modules ×35, prisma ×116 models, 40 migrations)
│  ├─ console/        Next.js operator UI (same-origin proxy to API; build-baked API URL arg)
│  ├─ webmail/        Standalone Next.js JMAP webmail + mail-ops admin
│  ├─ cli/            @fidscript-deploy/cli (npm bin: fidscript)
│  ├─ mcp-server/     @fidscript-deploy/mcp-server (npm bin: fidscript-mcp)
│  └─ whatsapp-api/   EXCLUDED from pnpm (other repo's management layer; own lockfile/CI)
├─ packages/          sdk · types · events · ui · eslint-config
├─ applications/      add-on stacks: app-runtime · instant · observability · package-manager · whatsapp
│  └─ <id>/{addon.yml, docker-compose.addon.yml, config files}
├─ installer/
│  ├─ docker/         docker-compose.yml (core), api-entrypoint.sh, pgbouncer.ini,
│  │                  traefik/{traefik.yml, dynamic/{platform,products,dynamic-deployments}.yml},
│  │                  secrets/ (generated, git-ignored), .env (generated)
│  └─ scripts/        install.sh · setup-wizard.sh · addons.sh · cloudflare.sh · dns.sh ·
│                     configure-firewall.sh · health-check.sh · docker-space-maintenance.sh ·
│                     rotate-jwt-secret.sh · sync-deployment.sh
├─ scripts/           audit-secret-permissions.sh · decrypt-backup.mjs · fix-extensions.mjs
├─ docs/              architecture / decisions / security / handover docs
├─ Dockerfile + apps/console/Dockerfile (identical console build), apps/api/Dockerfile (migrations gap F2),
│                     apps/webmail/Dockerfile
└─ .github/           EMPTY (workflows deleted 3796679)
```

**Responsibility split.** The **API** is the single control plane: it owns Docker builds/runs (`docker.sock` + buildx), DNS via Cloudflare (platform token file + per-project OAuth), mail via Stalwart JMAP/SMTP, storage via S3, and — through `INSTALLER_DIR`/`APPLICATIONS_DIR` bind mounts — it drives the *installer's own scripts* (`addons.sh enable/disable`) to bring add-ons up and down on demand, then publishes their DNS. **Traefik** is the universal edge (joins every network). **Console** is pure presentation (no CORS anywhere on the frontend; all cross-origin access is API-side, `main.ts:71-85`). The **add-ons** are self-contained service stacks that the core neither requires nor knows about at boot; coupling is via shared external networks + fixed container names + static route files.

---

## D. Hardcoded URLs, Domains & URLs — Consolidated Ledger

Full evidence per occurrence is in the audit-agent reports; this is the decision-grade ledger. Classification: **FIX** = genuinely ours, fine; **CONFIG** = should be env/config-driven; **BUG** = wrong on self-host; **LEAK** = committed credential/identity.

### D1. Platform domain (`PLATFORM_DOMAIN`) — inconsistent fallbacks
- Same variable, **three different defaults** across the API: `deploy.fidscript.com` (~15 sites, e.g. `cloudflare-zone.service.ts:23,37,56`, `email-bootstrap.service.ts:43`, `github-webhook.service.ts:66`, `registry-catalogue.service.ts:80`), `apps.local` (~8 sites, e.g. `dns-engine.service.ts:107`, `domain-wizard.service.ts:108`), `fidscript.com` (~5 sites, e.g. `webmail-sso.service.ts:74`, `mailbox-crud.service.ts:156`, `auth-device-link.service.ts:52`). → **BUG** (P0): a self-hosted instance with `PLATFORM_DOMAIN` unset gets random behavior per code path.
- Compose defaults: `installer/docker/docker-compose.yml:404-504` — every `PLATFORM_*`/`CORS_ORIGIN`/`INSTANT_*`/`MINIO_EXTERNAL_ENDPOINT` falls back to `deploy.fidscript.com` variants. → **CONFIG**.
- Console: `NEXT_PUBLIC_PLATFORM_DOMAIN ?? 'fidscript.com'` ×3 (`project-sidebar.tsx:33`, `project-topbar.tsx:56`, `deployment-configure-step.tsx:62`); user-facing snippets fall back to `https://fidscript.com` ×3 (`cli/page.tsx:35`, `connect/page.tsx:38`, `integrations/page.tsx:54`) and force `https://` (breaks HTTP-only LAN installs). → **CONFIG/BUG**.
- **`provisioning.service.ts:59-68` hardcodes `${slug}.deploy.fidscript.com` + `zoneDomain: 'deploy.fidscript.com'` with no env at all — the strongest genuine hardcode. → BUG (P0).**

### D2. Registry URLs
- `https://registry.fidscript.com`: `.npmrc:22`; 5× `publishConfig.registry` (cli, mcp-server, sdk, types, events); `DEFAULT_REGISTRY_URL` in `apps/cli/src/commands/registry-auth.ts:18` (env-overridable); console constants ×3; **generated user `.npmrc` in built projects at `node-buildpack.provider.ts:359` (no env)**; docs snippets. → **BUG** for self-host (user-built apps' npm installs reach *our* registry; a fresh self-host with its own package-manager add-on must set the equivalent).
- `REGISTRY_INTERNAL_URL: http://nextmavens-verdaccio:4873` baked at `docker-compose.yml:424,640` — points at the **other** registry project, not the addon's `fidscript_npm_registry`. → **BUG/LEAK** (vendor name in shipped core).

### D3. Instant / WhatsApp internal endpoints
- `INSTANT_API_HOST` default `http://fidscript_instant_server:8888` (`instant-client.service.ts:38`, compose:502) — only correct for the *addon* shape; the live host runs the `self-hosting` project where the name is `server`/`self-hosting-server-1`. → **BUG** unless env overridden.
- `EVOLUTION_API_URL` default `http://fidscript_whatsapp_api:3099` (compose:396-398) with service fallback `http://platform-api:8080` (`whatsapp.service.ts:66`) — again the legacy external project. → **BUG**.
- `products.yml` hardcodes `self-hosting-www-1:3000`, `self-hosting-server-1:8888`, `self-hosting-maven-repository-1:8081`, `whatsapp-nextmavens:3000`, `platform-api:8080`, `nextmavens-verdaccio:4873`, `nextmavens-registry-static:80`, `host.docker.internal:4876/4877`. → **LEAK + BUG** (shipped templates route to the live vendor host).

### D4. Mail / webmail / storage
- `PLATFORM_MAIL_HOST` default `mail.deploy.fidscript.com`; `STALWART_JMAP_URL` default `http://fidscript_stalwart:8080`; `WEBMAIL_BASE_URL`/webmail deep-links default `https://webmail.fidscript.com` (console ×3). → **CONFIG** (env exists; defaults are ours).
- `MINIO_ACCESS_KEY/SECRET` default `minioadmin/minioadmin` (`minio.provider.ts:29-30`); whatsapp S3 default `minioadmin` (`whatsapp/docker-compose.addon.yml:86,119`). → **CONFIG** (in-network is OK; not enforced).

### D5. OAuth / webhooks / ACME
- Cloudflare OAuth redirect default `http://localhost:3000/api/callback/cloudflare` (`cloudflare-oauth.service.ts:30`, env-overridable); GitHub callback default `http://localhost:3001` (`github-oauth-app.service.ts:21`); GitHub webhook URL built from `PLATFORM_DOMAIN ?? deploy.fidscript.com` (`github-webhook.service.ts:66`). → **CONFIG**.
- ACME `email: admin@fidscript.com` in committed `traefik.yml:45,55` — only fixed by the wizard. → **CONFIG** (installer has `ADMIN_EMAIL`).

### D6. Committed identities / credentials (LEAK — P0)
| Value (redacted) | File:line |
|---|---|
| Real Gmail as `GF_SECURITY_ADMIN_USER` | `applications/observability/docker-compose.addon.yml:166` |
| Real Stalwart admin user + password | `apps/webmail/.env.example` (tracked), `apps/webmail/.env.webmail` (untracked, on disk), `docs/HANDOVER.md` |
| Concrete 48-hex `AUTHENTICATION_API_KEY` | `applications/whatsapp/whatsapp-api.env.example` (~L131) |
| `TUMA_BUSINESS_EMAIL=nextmavensoffice@gmail.com` | same whatsapp example |
| Live VPS IP `72.61.89.110` | `apps/webmail/.env.webmail:7`; deleted CI workflow default (recoverable from git) |
| Webmail admin password / SSO secret | `apps/webmail/.env.webmail` (untracked) |

### D7. Other
- `APP_URL ?? 'https://fidscript.com'` (`organization.service.ts:323`); Cloudinary CDN account `dfp7uhzy3` in email HTML (`organization.service.ts:444`, `auth-magic-code-email.ts:34`); `REPO_URL` default `github.com/Mkid095/fidscript-deploy` (`install.sh:27`, env-overridable — acceptable as default, but for open-source it should be `FIDSCRIPT_REPO`-driven, which it is); cookie domain `.fidscript.com` ×2 in webmail (theme sharing, `theme-toggle.tsx:33-34`, `topbar.tsx:82-83`); `whatsapp.fidscript.com` ×~10 in committed `frontend.conf` + `frontend.dist/` assets; `test-email-provider.ts:9-34` hardcoded `deploy.fidscript.com`.

### D8. URL-registry question (your §4 ask)
Evidence: **yes, a central URL registry is needed.** Today "the platform's URL" is re-derived in ≥4 layers — installer `.env` (`PLATFORM_DOMAIN`, `DOMAIN`), compose defaults, per-API-service `ConfigService.get('PLATFORM_DOMAIN', <3 different fallbacks>)`, console build-args + host-header inference, CLI/SDK user config, and static traefik templates — and each layer has its own fallback. A `PlatformUrls` service (single env-consumer in the API, fail-loud when unset, exposed to console at runtime via one API call, consumed by the CLI/SDK docs generator) would collapse ~40 fallback sites into one. Traefik dynamic files should be generated from the same source at install time (the wizard already does `__DOMAIN__` substitution — extend it to all templates).

---

## E. Credentials & Configuration Inventory

**Generation & storage (sound part).** `install.sh`/`setup-wizard.sh` generate 64-hex / base64 / bcrypt secrets from `/dev/urandom` into `installer/docker/secrets/*.txt` (0700/0600, verified by `scripts/audit-secret-permissions.sh`); compose mounts `./secrets:/run/secrets:ro` (10 Docker secrets) plus `api.env`; the entrypoint materializes `*_FILE` env vars; add-on secrets are generated per add-on (`<id>_<name>.txt`, uid-adjusted for grafana 472 / prometheus 65534 / postgres 999). JWT + encryption keys are fail-closed in code (`common/secrets.ts` — throws on missing/`change-me`; historical dev defaults documented as removed).

**Required for a working core platform (no default ⇒ breaks):**
`DATABASE_URL`+`DIRECT_URL`, `JWT_SECRET(_FILE)`, `ENCRYPTION_KEY(_FILE)`, `POSTGRES_PASSWORD`, `REDIS_PASSWORD`, `MINIO_ACCESS/SECRET_KEY`, `STALWART_RECOVERY_ADMIN`, `SETUP_TOKEN_FILE` (all installer-generated).

**Optional, degraded-mode (API continues, feature off):** `NATS_URL`, `REDIS_URL` (rate-limit/JWT-blocklist fall back), `CLOUDFLARE_API_TOKEN_FILE` (DNS mgmt off), `GITHUB_CLIENT_ID/SECRET` (GitHub login off), `GEMINI_API_KEY(_FILE)` (AI off), `INSTANT_SUPERUSER_TOKEN(_FILE)` (Instant off), `EVOLUTION_API_KEY(_FILE)` (WhatsApp off), `TELEGRAM_BOT_TOKEN/CHAT_ID` (alerts/backup delivery off), `SIGNUP_INVITE_KEYWORD` (open registration + loud warning), `PLATFORM_REGISTRY_URL`, `APP_RUNTIME_REGISTRY_*`, `OBSERVABILITY_*`, per-project Cloudinary/Telegram creds (encrypted `ProjectEnv` rows).

**Defaults that are NOT safe / NOT ours:** `MINIO minioadmin` ×2, Stalwart JMAP dev-fallback hash (`stalwart-email.provider.ts:128-129`), `WHATSAPP_AUTHENTICATION_API_KEY=change-me`, `AUTHENTICATION_API_KEY=<concrete value committed>`, `CORS_ORIGIN=*` (credentials off — acceptable but wide), `smtp_from=noreply@localhost`, `SIGNUP_INVITE_KEYWORD` empty (open signups), Grafana admin user = real Gmail.

**Frontend exposure check:** console bakes `NEXT_PUBLIC_API_URL` at build (documented ARG); `INSTANT_ADMIN_TOKEN` is deliberately server-side-only (`connect/page.tsx:93`); webmail enforces same-origin server-side; CLI/MCP keys live in `~/.fidscript/`. No secret is exposed to client bundles beyond `NEXT_PUBLIC_INSTANT_APP_ID` (a public app id, by design).

**Duplication / conflicts:** `FIDScript_API_URL` (CLI, capital S) vs `FIDSCRIPT_API_URL` (MCP) — same concept, two spellings, and the console's generated MCP snippet uses the MCP one; `ADMIN_PASSWORD` = the ENCRYPTION_KEY value in `install.sh` (L348) but a separate wizard-generated password in `setup-wizard.sh` — the two paths disagree; `smtp_submission_pass` is a generated 64-hex (install.sh) but set equal to the Stalwart admin token (wizard L405).

---

## F. Existing Installation Process (what a fresh Ubuntu VPS user actually does today)

**Path 1 — `install.sh` (no-questions, run as root):** root+Ubuntu check → public IP detection (ipify/my-ip/ifconfig; IP-less if all fail) → install Docker+buildx+compose (apt; idempotent) → create networks (`fidscript`, `fidscript-app` — note: **not** the names the compose file uses) → clone/pull repo to `/opt/fidscript-deploy` (default `github.com/Mkid095/fidscript-deploy`, `--depth 1 -b main`) → symlink `/opt/fidscript` + 5 `/usr/local/bin/fidscript*` links → generate 14 secret files + symlinks (volume-guard: abort if DB volumes exist but credential files don't) → **regenerate `.env` + `secrets/api.env` (overwrites operator edits — F7)** → write IP-fallback `platform.yml` (no docker provider) → pre-create the 4 external networks → `docker compose up -d --build` → addon-apply block (dead, F1) → wait for health (warn+continue on failure) → `npx prisma migrate deploy` (no-op, F2) → print `http://<IP>:3001` + "open /setup".

**Path 2 — `setup-wizard.sh` (interactive, run after path 1):** domain → admin email → password → Cloudflare token (verify, list zones, store token file; the *in-browser* `/setup` flow persists it to the DB) → addon selection (**broken: scans deleted `installer/addons/`**) → review → secrets-if-missing → `.env` (incl. Instant host block) → `api.env` **only-if-absent** (correct) → pgbouncer userlist → DNS records (silent no-op, `services.tsv` deleted) → rewrite static `traefik.yml` (correct ACME email, docker provider) + dynamic files → install space-maintenance cron (03:30 daily) → print setup token → **operator manually runs `docker compose up -d`**.

**Prerequisites:** root, Ubuntu/Debian, outbound internet (github.com, download.docker.com, Docker Hub, ghcr.io, gcr.io, ipify). DNS: either a Cloudflare token (wizard/in-browser `/setup`) or manual records. **What can fail on a fresh clone:** F2/F3/F4 above; nats empty-file mount; stalwart hard-fail; addon secret generation needing `python3-bcrypt` or `apache2-utils` (apt-installed mid-run); first-boot traefik 404s on the docker provider until docker-proxy is up (no `depends_on`).

**Ordering (actual):** infra (postgres→pgbouncer, redis, nats, minio, stalwart order-free) → api (depends_on all healthy) → dashboard → then, independently: add-ons on demand (each self-contained), foreign external networks pre-created by the installer so `up` never aborts. **No circular `depends_on`**; coupling is via shared networks + baked container names (order-independent at boot, fragile at rename time).

**Updates / recovery:** no CI, no update pipeline (workflows deleted). Manual: `git pull` + `docker compose up -d --build`, or `sync-deployment.sh` (rsync model, legacy). Dr. Runbook: `docs/SECURITY.md` §4 + `scripts/decrypt-backup.mjs` (AES-256-GCM, PBKDF2-SHA-512 100k); JWT rotation via `rotate-jwt-secret.sh` (7-day dual-secret window). `health-check.sh` endpoint checks are silently skipped on real installs (F10 — wrong `.env` path).

---

## G. Application Dependency Matrix & Installation Order

**Mandatory core:** postgres, pgbouncer, redis, nats, minio/rustfs, stalwart, traefik(+docker-proxy), api, dashboard.
**Optional add-ons (independent, any order, any subset):** instant · whatsapp · package-manager · app-runtime · observability.
**Optional integrations (env-gated, no container):** Cloudflare DNS token/OAuth, GitHub OAuth+webhooks, Gemini, Telegram, Cloudinary, Stalwart SSO secret.

**Install sequence (proposed, from actual deps):**
1. Prereq checks + secrets + networks (installer) → 2. core infra → 3. api + migrations (fix F2 first!) + seed → 4. dashboard → 5. `/setup` in-browser (domain, CF token, admin password) → 6. add-ons in any order (`addons.sh enable`): instant (its own postgres/S3 chain), observability (needs core postgres for exporter), whatsapp (self-contained; management image must be built from the other repo), package-manager, app-runtime → 7. integrations (GitHub Oauth app, Gemini key, Telegram).

**What depends on what (high-signal edges):**
- api → {postgres, pgbouncer, redis, nats, minio} (hard, `depends_on healthy`); → stalwart (soft: send-queue degrades); → external `self-hosting`/`evolution`/`registry`/`fidscript-instant` networks (hard for `up` to succeed — pre-created empty).
- dashboard → api; dashboard joins external `registry` (phantom `nextmavens-verdaccio` reference).
- traefik → every network; docker provider → docker-proxy (no depends_on — boot race, masked by file provider).
- observability.postgres-exporter → core postgres (only cross-app hard data dep).
- whatsapp-frontend/whatsapp-api → api (SaaS routes; no `depends_on` → 502s until api up).
- app-runtime ← api build engine (`APP_RUNTIME_REGISTRY_URL` empty ⇒ pushes skipped).
- instant ← api provisioning (token-gated, not container-gated).
- **App identity records live in the installer's `FIDScript_ADDONS` line in `.env`, NOT in the DB** — the API DB has `InstallationStatus/InstallationSettings/IntegrationProvider` but no `Application`/`Addon` model.

---

## H. External Integration Inventory

| Integration | Where | Req/Option | Auth | URLs / creds | Assumes our infra? |
|---|---|---|---|---|---|
| Verdaccio npm registry | `applications/services/registry-provider/*`, `registry-config/account/sync.service.ts`, `deployments/runner/image-registry.service.ts` | Option | couchdb-user protocol + htpasswd secret; file-level config rewrite + container restart | `REGISTRY_INTERNAL_URL` (baked: **nextmavens** host — bug), `PLATFORM_REGISTRY_URL ?? https://registry.fidscript.com` | **Yes — two bugs, both ours** |
| InstantDB | `modules/instant/*` | Option (token-gated) | superuser `per_…` PAT from file; per-project app admin tokens | `INSTANT_API_HOST` default `fidscript_instant_server:8888` (addon shape only) | Yes on live host (self-hosting shape) |
| Stalwart mail | `modules/email/providers/stalwart*`, `smtp/*` | Core (degrades w/o creds) | basic JMAP/SMTP; password chain: Secret table → env → admin token → recovery hash → **hardcoded dev hash (P0)** | `fidscript_stalwart:8080` default | In-network; dev fallback is the risk |
| MinIO/RustFS | `modules/storage/*` | Core | access/secret keys | `minio:9000` + `minioadmin` defaults | In-network |
| Cloudflare DNS | `modules/domains/providers/cloudflare*`, `cloudflare.sh` | Option | API token from `/run/secrets/cf_api_token` OR per-project OAuth | `api.cloudflare.com`; DoH `cloudflare-dns.com` as DNS oracle even for non-CF domains | No (SaaS) |
| GitHub | `modules/app-auth/*`, `deployments/services/github-webhook*` | Option | operator token; optional OAuth app (placeholders rejected); per-project HMAC webhook secret | webhooks to `https://{PLATFORM_DOMAIN}/api/v1/webhooks/github` (default domain ours) | No |
| WhatsApp/Evolution | `modules/whatsapp/*`, `whatsapp-auth` | Option | `EVOLUTION_API_KEY(_FILE)`; project keys encrypted | `http://fidscript_whatsapp_api:3099` / `http://platform-api:8080` | Yes (legacy project) |
| Gemini | `modules/ai/providers/gemini.provider.ts` | Option | `GEMINI_API_KEY(_FILE)` | Google SaaS | No |
| Telegram | storage provider + space-guard/backup alerts | Option | bot token + chat id | api.telegram.org (bot token in public download URLs — noted) | No |
| Cloudinary / GoDaddy / Namecheap | storage/DNS provider classes | Option | per-project encrypted creds | only Cloudflare wired into `DnsProviderFactory`; Cloudinary CDN id hardcoded in mail HTML | Partial |
| NATS JetStream | events + queues | Option | — | in-network | No |
| Payments / Subscriptions / POS / Commission / Shop | **NOT PRESENT** | — | — | no Stripe/Paddle/etc. anywhere; marketplace module is catalog/submission/review only | — |

**Connection failures:** every optional integration degrades (logged, feature flagged unavailable), which is the right posture; the exceptions that *silently* fail: registry internal URL (DNS miss ⇒ "unavailable"), webmail SSO base (`https://webmail.{domain}` hardcoded-https), GitHub webhook endpoint when Redis is down (rate-limiter behavior unverified).

---

## I. Application Record-Keeping (what exists / what's missing)

**Exists:** `addon.yml` manifests (id/title/summary/requires/conflicts/host_ports/secrets); installer state `FIDScript_ADDONS` in `.env`; API catalogue (`applications.catalog.ts` — presentation + installability + MCP metadata); runtime detection via `docker ps` name sets (`application-runtime.service.ts:13-19`, dual-name aliases); install jobs (in-memory, lost on restart); DNS records per add-on (via the *deleted* `services.tsv`); credential probing per app (`platform-credentials.service.ts`); `InstallationStatus`/`InstallationOperation`/`InstallationSettings(Version)`/`IntegrationProvider` DB models (platform install, not app install); health: API `/health` (pg/redis/nats/minio), per-project 8-checker `project-health` rollup, webmail `/api/health`, container-space guard, grafana dashboards.

**Missing (gaps):** no `Application`/`Addon` DB model (installation record is a line in a `.env` file + heuristic container names); install jobs volatile (no persisted history, no timestamps beyond memory); `application-manifest.reader.ts:29` reads the **deleted** `installer/addons/` → add-on catalogue empty on any host (the API side of the Applications screen shows only core apps); `application-services.reader.ts` reads deleted `services.tsv` → no DNS publishing for add-on consoles; no per-app version tracking; no per-app config records (each app's env lives in compose interpolation, not queryable); no upgrade procedure (add-ons follow the repo; the foreign `self-hosting`/nextmavens stacks have none).

**Recommendation (design only):** add an `Addon` model (id, version, manifest hash, installed_at, last_job, state, container_names, hosts, endpoints, config digest) written by the API after `addons.sh` completes; keep the `.env` line as the source of truth for *enablement* but record *outcome* in the DB; persist install jobs; point the manifest reader at `applications/`.

---

## J. Security & Self-Hosting Risks (ranked)

**P0 (fix before any open-source release):**
1. **Committed live credentials** (§D6): webmail env example (Stalwart admin user+password), observability compose (Grafana admin Gmail), whatsapp example (concrete Evolution API key + vendor email), `docs/HANDOVER.md`. Rotate all; scrub; add secret-scanning to CI (CI currently doesn't exist).
2. **Stalwart JMAP dev-fallback hash** of `FidscriptAdmin2024!` (`stalwart-email.provider.ts:128-129`) — a mail plane running on a public password when env is unset. Fail closed instead.
3. **Fresh install leaves no schema** (F2) + **hardcoded build context** (F3) + **deleted config mounts** (F4) — the "independent install" claim is false today.
4. **`provisioning.service.ts:59-68`** hardcoded `deploy.fidscript.com` subdomains/zone — a self-hosted install provisions domains into *our* zone assumptions.

**P1:**
5. `registry.fidscript.com` in generated user-project `.npmrc` (P0-ish for self-host data independence), `REGISTRY_INTERNAL_URL → nextmavens-verdaccio`, `EVOLUTION/INSTANT` legacy defaults (§D2/D3).
6. `PLATFORM_DOMAIN` triple-fallback inconsistency (~40 sites, 3 values).
7. `minioadmin` defaults (core + whatsapp S3).
8. `POST /webhooks/github` guarded only by Redis rate-limit + per-project HMAC — verify fail-closed when Redis is down.
9. CORS default `*` (no credentials — low risk; fine behind the proxy).
10. API has rw `/var/run/docker.sock` by design (deployment engine) — the docker-proxy TCP bridge is the only *other* socket path; keep it internal-only (it is; no host port).
11. Stale `apps/api/dist/**` in the worktree contains old defaults (build-output hygiene: gitignore + don't commit).

**P2/P3:** cookie-domain hardcode (webmail theme, cosmetic); Cloudinary CDN id in mail HTML; `FIDScript_`/`FIDSCRIPT_` env spelling split; `admin@fidscript.com` ACME email in committed static traefik; `SIGNUP_INVITE_KEYWORD` empty = open registration default (intentional? document it); unguarded root `/metrics` (public platform series — token-gated per-project series, OK, but note).

**Can a self-hosted instance run with zero coupling to our infra?** Runtime: yes (all creds generated locally; no phone-home; DoH via Cloudflare is the only external oracle, swappable). Content: no — registry URLs, webhook domains, mail HTML branding, docs snippets, and the `registry.fidscript.com` npm scope pin all point at us until the §D fixes land. Secrets: fully local.

---

## K. Proposed Target Architecture (validated against the codebase)

The conceptual A/B/C/D structure in your brief maps almost 1:1 onto what's already there — the platform is *designed* for it; the work is completion, not invention:

- **A. Platform Core → exists, needs a URL registry + app registry.**
  - `PlatformUrls` service (single `PLATFORM_DOMAIN`/`SERVER_IP` consumer; fail-loud; published to console via one API endpoint; consumed by docs/snippet generators) replaces ~40 fallback sites.
  - `Addon` DB model + persisted install jobs (from §I).
  - Installation orchestrator already exists (`installation.service.ts`, steps DNS→Proxy→Certificate→Email→Health + setup-token guard) — wire its DNS step to the restored `services.tsv` (move it to `installer/config/` or into `applications/<id>/` alongside the manifest).
- **B. Applications → keep the addon model; fix discovery.** `addons.sh` is the right shape (manifest + fragment + secret generation + `.env` merge). Point the API's manifest reader at `applications/`; record outcomes in DB; give each add-on a `version` field in `addon.yml` (upgrade management = re-apply manifest + migrate data volumes).
- **C. Integrations → already env-gated & degraded-mode; standardize.** One `IntegrationProvider` record per provider (model exists; populate rows from config), connection-test endpoints per provider (pattern exists in `platform-credentials.service.ts`), and move `REGISTRY_INTERNAL_URL`/`INSTANT_API_HOST`/`EVOLUTION_API_URL` defaults to *the platform's own addon container names* (the `fidscript_*` names), with legacy external-project names as an explicit opt-in env, not the default.
- **D. Infrastructure → keep compose + traefik; make bootstrap hermetic.** Restore `installer/config/{nats-server.conf, stalwart/config.json, services.tsv}`; ship the static `traefik.yml` template with `__ACME_EMAIL__`; fix the F2/F3 defects; make `install.sh` idempotent for `.env` (wizard's only-if-absent semantics); add the missing CI (lint/typecheck/test/integration + secret-scan + "fresh-VM smoke install" job).

This supports a fresh VPS install because: every URL is derived from one domain input; every credential is generated at install; every optional app degrades cleanly; Traefik pre-created external networks make add-on stacks order-independent; and the API drives add-on lifecycle through the installer's own scripts (one record of truth).

---

## L. Proposed Installation Workflow (target experience)

| # | Step | Who | Automatic? |
|---|---|---|---|
| 1 | `curl -fsSL <repo>/install.sh \| sudo bash` (or clone) | user | auto |
| 2 | Prereq checks (root, Ubuntu, RAM/disk, internet, Docker) | installer | auto (fail with fix-hints) |
| 3 | Generate all secrets + `.env` (only-if-absent) | installer | auto |
| 4 | Core infra up (postgres→pgbouncer→redis→nats→minio→stalwart→traefik) | installer | auto |
| 5 | API image (with migrations!) + `migrate deploy` + seed; dashboard build (repo-relative context) | installer | auto |
| 6 | In-browser `/setup` (setup-token gated): primary domain, admin password, Cloudflare token/OAuth, DNS publish, cert | user (guided UI) | semi-auto |
| 7 | App selection: wizard screen lists every add-on from `applications/` with its manifest (deps, ports, secrets, hosts) — user ticks; `addons.sh enable` runs in dependency order; per-app status streamed | user choice, auto exec | semi-auto |
| 8 | Integrations: GitHub OAuth app + webhook, Gemini, Telegram, registry login — each with connection test | user | semi-auto |
| 9 | Connection tests + health dashboard (API `/health` + per-app probes + grafana link) | installer | auto |
| 10 | Print operator card: domains+records, ports (25/465/993/80/443 + add-on ports), firewall script, backup/DR + JWT-rotation runbooks | installer | auto |

User inputs needed exactly once: domain, admin email+password, Cloudflare token (or manual DNS), add-on selection, optional integration keys. Everything else deterministic and idempotent.

---

## M. Prioritized Issues

**P0 — blocks independent install or is a security hole**
| # | Issue | Evidence | Consequence | Resolution |
|---|---|---|---|---|
| P0-1 | API image missing Prisma migrations | `apps/api/Dockerfile:66-67` | Fresh DB has no schema; seed fails; no login | `COPY apps/api/prisma/ ./prisma/`; add smoke test (fresh-VM job) |
| P0-2 | Hardcoded dashboard build context | `installer/docker/docker-compose.yml:613-615` | `compose up --build` fails off the author's machine | `context: ../..` + `dockerfile: apps/console/Dockerfile` |
| P0-3 | Deleted `installer/config/` still mounted/read | compose:211,308-313; `application-services.reader.ts:32`; `dns.sh:14` | Stalwart won't start; nats crash-loops; add-on DNS dead; wizard DNS dead | Restore 3 files (in git history) or generate them at install; add startup validation |
| P0-4 | Committed live credentials | §D6 list | Real accounts exposed in a public repo | Rotate Stalwart admin, Grafana admin, Evolution key, webmail admin; scrub files; git history rewrite or accept-and-rotate |
| P0-5 | Stalwart JMAP dev-fallback password hash | `stalwart-email.provider.ts:128-129` | Mail plane on public password if env unset | Fail closed (throw at provider init when no resolvable password) |
| P0-6 | `provisioning.service.ts` hardcoded domain | :59-68 | Self-host provisions `*.deploy.fidscript.com` | Read from `PlatformUrls` |
| P0-7 | `install.sh` dead addon-apply (undefined `INSTALLER_DIR`) | `install.sh:512` | Addons never auto-applied post-install | Define var or drop block; add to L-step of target flow |

**P1 — major architecture/installation problems**
P1-1 `PLATFORM_DOMAIN` triple-fallback → `PlatformUrls` (§K). P1-2 `registry.fidscript.com` in generated `.npmrc` + console/CLI constants → config-driven (`PLATFORM_REGISTRY_URL` already exists; make it *the* source, default to `registry.$PLATFORM_DOMAIN`). P1-3 legacy `nextmavens`/`self-hosting`/`platform-api` container names as defaults → opt-in. P1-4 `minioadmin` defaults → installer-generated keys (already have secret files; wire them). P1-5 manifest reader + wizard addon step pointing at deleted `installer/addons/` → `applications/`. P1-6 no `Application`/`Addon` DB record + volatile install jobs → §I model. P1-7 no CI/CD (workflows deleted) → restore minimal CI + secret scan + fresh-VM install test. P1-8 `install.sh` clobbers `.env`/`api.env` on re-run → only-if-absent semantics. P1-9 GitHub webhook guard behavior without Redis → make fail-closed. P1-10 static `traefik.yml` (ACME email, no docker provider) only fixed by manual wizard → template it with `__ACME_EMAIL__`.

**P2 — maintainability/ops** stale `apps/api/dist` committed; `FIDScript_`/`FIDSCRIPT_` spelling split; `admin@fidscript.com` ACME; Cloudinary id in mail HTML; `health-check.sh` silent-skip (F10); `SIGNUP_INVITE_KEYWORD` open-registration default documented; `.gitignore`/`pnpm-workspace.yaml`/`docs` stale references to `installer/addons`; wizard/install `.env` drift (`ADMIN_PASSWORD`, smtp submission pass).

**P3 — future** per-app versioning + upgrade path; URL-registry published to CLI/SDK docs generator; replace Cloudflare DoH oracle with local resolver; multi-region/backup-restore drill automation; open-source packaging of the whatsapp management image (currently built from the private other repo — hard blocker for full open-source independence of the whatsapp app).

---

## N. Implementation Roadmap

**Phase 0 — Trust & Safety (1–2 days, no feature work):** rotate+scrub §P0-4 secrets; delete/neutralize `dist` from the worktree; add `.env*` secret-scan to a restored minimal CI. Acceptance: no committed live credentials; CI green.

**Phase 1 — Hermetic bootstrap (fix P0-1/2/3/7):** migrations into the image; repo-relative build context; restore/generate `installer/config/*`; define `INSTALLER_DIR`; only-if-absent `.env` writes; startup self-validation ("which of nats/stalwart/traefik config are missing, and here's the fix"). Acceptance: `install.sh` on a blank Ubuntu 22.04 VPS reaches `/setup` with schema, seed, and all core services healthy — verified by an automated smoke job.

**Phase 2 — PlatformUrls + URL dedupe (P1-1/2/3, D8):** single domain consumer, fail-loud defaults, console/CLI/snippets/templates all derive from it; `registry.$PLATFORM_DOMAIN` default. Acceptance: grep for `fidscript.com` in *non-test, non-docs* source returns only the brand/README; a fresh install with domain `example.io` shows zero fidscript.com URLs in UI snippets, mail HTML, generated `.npmrc`, webhook URLs.

**Phase 3 — Application registry (P1-5/6, §I):** `Addon` model + persisted jobs + manifest reader pointed at `applications/` + restore `services.tsv` DNS publishing; wizard addon selection working. Acceptance: Applications screen lists real add-ons with install history, per-app hosts, and enable/disable from UI; DNS records auto-publish.

**Phase 4 — Credentials hardening (P0-5, P1-4/9):** fail-closed Stalwart, generated MinIO keys, webhook fail-closed, `minioadmin` removal. Acceptance: security review checklist; zero "default credential" hits in code scan.

**Phase 5 — CI/CD + open-source packaging (P1-7, P3):** full CI (lint/typecheck/test/integration + secret scan + fresh-VM install), release process, whatsapp-management image packaging decision (open-source it or make the whatsapp app explicitly "BYO image"), upgrade path (manifest `version` + data-volume migration policy). Acceptance: `git tag` → signed release → `install.sh` upgrades a running platform without data loss (drill on staging).

---

## O. Final Readiness Assessment

| Dimension | Rating (0–5) | Evidence |
|---|---|---|
| Independent VPS installation | **1** | F2+F3+F4 make a fresh install fail or boot half-down; wizard DNS/addon steps dead; install block dead (F1) |
| Custom domain support | **2.5** | `PLATFORM_DOMAIN` flows through most places (compose defaults, wizard templates, API) but ~40 inconsistent fallbacks + 3 fully-hardcoded sites (provisioning, buildpack .npmrc, registry internal URL) point at ours |
| Dynamic URL configuration | **1.5** | env vars exist; no single source; console build-bakes its API URL; host-header inference forces `https://`; no URL-registry service |
| Independent credentials | **3.5** | installer generates everything locally, fail-closed JWT/encryption, file-mounted secrets, permission audit; docked for committed live creds (P0-4), Stalwart dev fallback (P0-5), `minioadmin` defaults |
| Modular application installation | **4** | the addon model (manifest + fragment + secrets + on-demand `addons.sh` + UI-driven install) is genuinely good — the best part of the platform; docked for reader/manifest path mismatch (P1-5) |
| Dependency management | **2.5** | add-ons are self-contained and order-free (verified §G); but core has phantom refs to external projects (`nextmavens-verdaccio`, `platform-api`) and no DB-level dependency/record |
| Application tracking | **1.5** | container-name heuristics + a `.env` line; no DB records, no versioning, volatile jobs |
| Upgrade management | **0.5** | manual git-pull + rebuild; no CI; no version fields; no migration policy for add-on data volumes |
| Integration independence | **3.5** | all integrations degrade cleanly and are env-gated; registry/instant/whatsapp defaults still assume our/legacy hosts |
| Operational monitoring | **4** | health endpoints, per-project 8-checker rollup, observability add-on (prometheus+grafana+loki+cAdvisor+postgres-exporter), space guard, encrypted scheduled backups + DR decrypt tool |

**Bottom line:** the runtime platform is far more modular and self-hostable than the bootstrap claims — the addon architecture, degraded-mode integrations, and monitoring are production-grade. The blockers are all *front-door* problems: a broken fresh-install path (schema, build context, deleted config), a domain/URL layer that defaults to the vendor's infrastructure, committed live secrets, and no app-record/upgrade story. Phases 0–2 of §N (a week of work, no new architecture) would move "independent VPS installation" from 1 → 4 and make the open-source claim true.

---

*Evidence base: full file:line inventories from five read-only sweeps (repo map, installer/infra flow, API modules/DB/config/integrations, frontends/packages, cross-app interconnection map + repo-wide domain/credential grep). Redactions applied to all credential values. Nothing in the codebase was modified.*
