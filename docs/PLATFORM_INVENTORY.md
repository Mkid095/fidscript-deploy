# FIDScript Platform Inventory

> Part of the packaging audit (2026-12-21). Scope: every component the platform
> ships, runs, or publishes — core apps, infrastructure services, add-ons, and
> tooling. Status lines distinguish **verified** (read from this repo / the
> Instant fork repo) from **inferred** (from `docs/`, health-check scripts, or
> the installer's own expectations). No live `docker ps` was available in this
> read-only audit; "production status" follows the audit brief: the
> observability add-on's containers are currently **ABSENT** on the live host
> while their volumes exist; the WhatsApp/Evolution and Instant stacks run as
> their own older-generation containers.

**Where things live**

- Core apps & packages: `apps/*`, `packages/*` (pnpm workspace;
  `pnpm-workspace.yaml` globs `apps/*`, `packages/*`, `scripts/*` and
  **excludes** `apps/whatsapp-api`).
- Core infra stack: `installer/docker/docker-compose.yml` (container names
  `fidscript_*`).
- Add-on stacks: `applications/<id>/{addon.yml, docker-compose.addon.yml}`,
  merged into the core compose project by `installer/scripts/addons.sh`
  (selection recorded in `installer/docker/.env` as `FIDScript_ADDONS="a,b"`).
- Feature catalog: `installer/features/manifest.yml` — the machine-readable
  list of features (core vs addon, containers, env, secrets, health checks)
  that the installer, the API's application catalogue, and (planned)
  `fidscript install <feature>` all read from one place.
- Instant **data plane** (separate repo): `/home/ken/projects/core/instant`
  (Clojure fork of InstantDB; self-hosting compose
  `self-hosting/docker-compose.with-caddy.yml`; server image
  `instant-server:fidscript` built from that repo via
  `self-hosting/build-server.sh`). On the live host it runs as the
  `self-hosting-*` compose project — the *newer* add-on in this repo
  (`applications/instant/`) is what a fresh install would run instead.

---

## 1. Core applications (`apps/`)

| App | What it is | Where it lives / runs | Deployment | Production status |
|---|---|---|---|---|
| **FIDScript API** (`@fidscript/api`) | The platform control plane. NestJS 10 + Prisma 5; 34 feature modules (see §4). Owns the deployment engine (drives the host Docker daemon through the socket), DNS, mail, storage, functions, queues, realtime, Instant provisioning, registry account management, MCP keys | `apps/api/` → image `fidscript-api:latest`, built from the **monorepo root** (`context: ../..` of the compose file, `dockerfile: apps/api/Dockerfile`); container `fidscript_api`, port 3001 | `docker compose up` in `installer/docker/` | Healthy (inferred — the live platform serves the console; `GET /api/v1/health` is the installer's health check) |
| **Console / Dashboard** (`@fidscript/console`) | The operator UI (Next.js 15). Serves the dashboard at the apex; same-origin proxy to the API (`API_INTERNAL_URL=http://fidscript_api:3001`); build-arg `NEXT_PUBLIC_API_URL=https://api.${DOMAIN}` baked into the bundle | `apps/console/` → `fidscript-console:latest` (root `Dockerfile`, identical to `apps/console/Dockerfile`); container `fidscript_dashboard` | Same compose project. **Known defect (verified, carried from the 2026-12-02 audit):** the compose build context is an absolute author-host path (`context: /home/ken/projects/apps/fidscript-deploy`) — a fresh VPS build fails on it | Healthy (inferred) |
| **Webmail** (`@fidscript/webmail`) | Standalone Next.js JMAP webmail + mail-ops admin (DNS/TLS/blocklist screens, SSO from the platform via `WEBMAIL_SSO_SECRET`). SQLite on a volume; talks to Stalwart JMAP | `apps/webmail/` (own `Dockerfile`, `docker-compose.yml`, `prisma/`, `data/webmail.db` in the worktree) | On the live host it runs **as a host process** — Traefik's `fidscript-webmail` service points at `http://host.docker.internal:3100` (`products.yml:186-191`); the shipped compose in `apps/webmail/docker-compose.yml` is for standalone installs (`127.0.0.1:3100:3000`) | Healthy (inferred — the webmail router answers at `webmail.fidscript.com`) |
| **CLI** (`@fidscript-deploy/cli` v1.7.5, bin `fidscript`) | Operator/developer CLI over the platform SDK: projects, deployments, functions, Instant credentials, registry link/publish | `apps/cli/`; **published to `https://registry.fidscript.com`** (`publishConfig.registry`); consumers run it on their own machines | Not a container | n/a (user-machine tool) |
| **MCP server** (`@fidscript-deploy/mcp-server` v1.0.11, bin `fidscript-mcp`) | Exposes the platform to AI agents (Model Context Protocol) with per-call scope re-validation against the API's `mcp` module. Env: `FIDSCRIPT_API_URL` (default `http://localhost:3001`), `FIDSCRIPT_API_KEY` required | `apps/mcp-server/`; published to `registry.fidscript.com`; the Instant MCP bridge also runs as a host process at `host.docker.internal:4876` on the live host (routed by `products.yml`) | Not a container | n/a |
| **WhatsApp API** (management layer) | The WhatsApp management layer (projects, per-project API keys, instance registry). **Deliberately excluded from this pnpm workspace** (`pnpm-workspace.yaml` `!apps/whatsapp-api`): separate repo, own lockfile/CI; the add-on's `management` profile expects an operator-built image `fidscript-whatsapp-api:latest` (`WHATSAPP_API_IMAGE`) | `apps/whatsapp-api/` is not in this worktree (removed from the workspace; the add-on comment says the in-repo copy is missing `manager/` + chatbot integrations) | `docker compose --profile management up -d` after supplying the image | Absent/orphaned in this repo; the live WhatsApp platform is the older-generation `next-mavens-evolution-api` / `platform-api` project (see §3) |

### Shared packages (`packages/`)

| Package | Role |
|---|---|
| `@fidscript-deploy/sdk` v1.4.2 | The platform SDK — typed client modules per platform area (~25 public modules over 59 source files: auth, deployments, domains, email, functions, instant, queues, realtime, registry, storage, whatsapp, …); `baseURL` required (no default); realtime over socket.io. **Published** to `registry.fidscript.com` |
| `@fidscript-deploy/types` v1.0.2 | Shared TS contracts (API/SDK/MCP single source of truth). Published |
| `@fidscript-deploy/events` v1.0.3 | Event-name union + payload validation (NATS bus events). Published |
| `@fidscript-deploy/ui` | React component kit (workspace-private, consumed by the console) |
| `eslint-config` | Shared lint config (workspace-private) |

All are workspace links in-repo; the published four go to the platform's own
Verdaccio registry (`.npmrc`: `@fidscript-deploy:registry=https://registry.fidscript.com`).

---

## 2. Core infrastructure stack (`installer/docker/docker-compose.yml`)

All containers carry the `fidscript_` name prefix and join the
`fidscript-deployment` network unless noted.

| Container | Image (pin) | What it is | Notes |
|---|---|---|---|
| `fidscript_docker_tcp` | `node:20-alpine` | TCP proxy (:2375) that rewrites Docker API version `v1.24 → v1.41` for the raw Unix socket (`docker-version-proxy.js`) | The only sanctioned path for Traefik's Docker provider; the API gets the real socket directly |
| `fidscript_traefik` | `traefik:v3.3` | The single edge: file provider (`traefik/dynamic/`), Docker provider (via the TCP proxy), ACME resolvers (DNS-01 Cloudflare + HTTP-01), Prometheus metrics; joins every product network | Pinned IP `10.0.8.3` on the `fidscript-mail` network (start-order race, compose comment :76-83) |
| `fidscript_postgres` | `postgres:16-alpine` | Platform DB (`fidscript` db/user) | Volume `fidscript_postgres`; API uses it **directly** for migrations/seed and via pgbouncer at runtime |
| `fidscript_pgbouncer` | `pgbouncer/pgbouncer:1.15.0` | Connection pool (transaction mode) | Entrypoint resolves `postgres` → IP at boot and rewrites `pgbouncer.ini`; userlist is a Docker secret (`auth_type = trust`, uid 70) |
| `fidscript_redis` | `redis:7-alpine` | Cache/queues, sessions, Redis-locked platform backups | Password from `secrets/redis_password.txt`; AOF on |
| `fidscript_nats` | `nats:2.10-alpine` | Event bus + queue transport (`queues`/`events` modules) | Config mounted from `../config/nats-server.conf` (**missing from this checkout** — see CONFIGURATION_INVENTORY) |
| `fidscript_minio` | `rustfs/rustfs:1.0.4` | S3 object storage (MinIO replacement — the `minio/*` images are no longer anonymously pullable from Docker Hub; the service is deliberately still named `minio` so `MINIO_ENDPOINT=minio:9000` keeps working) | S3 API :9000, console :9001 |
| `fidscript_stalwart` | `stalwartlabs/stalwart:v0.16.10` (env-pinned `STALWART_VERSION`) | The mail platform: SMTP/IMAP/JMAP MTA + web admin; DKIM/SPF/DMARC auto-integration is driven by the API's `email` module through JMAP admin | Static IP `10.0.8.2`; host ports 25/143/587/465/993; bootstrap `config.json` (RocksDB data store) at `../config/stalwart/config.json` — **missing from this checkout**; `create_host_path: false` means compose fails hard without it. Backing store is RocksDB on its own volume (compose comment :332-335) — it does **not** use the platform postgres/redis |
| `fidscript_acme_wildcard` | built `fidscript-acme-wildcard:latest` (debian:bookworm-slim + lego v4.23.0 fetched from GitHub at image build) | Issues/renews the `*.PLATFORM_DOMAIN` wildcard cert (DNS-01 via the Cloudflare token) every 6 h and publishes fullchain+key to `traefik/certs/wildcard/` — the websecure default certificate | `acme-wildcard/{Dockerfile,loop.sh}` are **untracked** in this checkout (not in `git ls-files`); without a CF token the loop just sleeps |
| `fidscript_api` | `fidscript-api:latest` (built from repo root) | The control plane (§1) | Mounts the Docker socket (group `DOCKER_GID`), the installer dir (rw), `applications/` (rw), the secrets dir (ro, 644 files), the Traefik dynamic dir (rw); serves `/install.sh` (`INSTALL_SCRIPT_PATH=/opt/fidscript-install/install.sh`) |
| `fidscript_dashboard` | `fidscript-console:latest` | The operator UI (§1) | Also joins the `registry` network for direct Verdaccio reads |

**Volumes:** `fidscript_{postgres,functions,redis,nats,minio,stalwart}` + ACME
state volumes `fidscript_acme_dns` / `fidscript_acme_http` (named volumes), plus
`fidscript_functions` for deployed edge-function handlers.

**External networks the core compose declares** (created by the installer if
the matching product isn't installed): `self-hosting_self-hosting_default`,
`next-mavens-evolution-api_platform-net`, `nextmavens-registry_default`,
`fidscript-instant` — this is how one install talks to the older-generation
products on the live host (see SERVICE_DEPENDENCY_MAP, §4).

**Host maintenance (not containers):** `docker-space-maintenance.sh` as a daily
03:30 cron (`/etc/cron.d/fidscript-space` or the operator's crontab),
`configure-firewall.sh` (opens the mail faces 25/465/587/993),
`rotate-jwt-secret.sh` (JWT grace window), `sync-deployment.sh`.

---

## 3. Add-on stacks (`applications/`)

Installed on demand by `fidscript-addons enable <id>`; the selection is
recorded in `installer/docker/.env` (`FIDScript_ADDONS`); secrets are generated
into `installer/docker/secrets/<addon>_<name>.txt`.

| Add-on | Containers | What it is | Production status |
|---|---|---|---|
| **app-runtime** | `fidscript_registry` (`registry:2`) | Local Docker image registry (htpasswd) so built app images survive daemon prunes; internal :5000, not published | Orphaned/absent on the live host (inferred) — the API's registry push targets `APP_RUNTIME_REGISTRY_URL` (empty default) and skips when absent |
| **email** | (no new services — merges onto the core `fidscript_stalwart`) | The package manifest for the mail server; in the shipped layout Stalwart is **core**, so enabling it is a no-op merge that keeps the catalogue honest (`addon.yml` comment); `kind: core` in `manifest.yml` too ("welded into core; the split is tracked in docs/INSTALLATION_SYSTEM_2026-12-09.md") | Healthy via the core Stalwart |
| **instant** | `fidscript_instant_postgres` (pg17, `wal_level=logical`, pg_hint_plan), `fidscript_instant_storage` (rustfs S3), `fidscript_instant_init` (one-shot bucket creator), `fidscript_instant_server` (`ghcr.io/instantdb/server:latest`, overridable via `INSTANT_SERVER_IMAGE`), `fidscript_instant_console` (the Instant dashboard image), `fidscript_instant_maven` (caddy serving the Kotlin SDK) | The InstantDB-compatible data plane the API provisions per project (`databases`/`instant` modules); network `fidscript-instant` (external, the API joins it) | **Superseded on the live host**: the production data plane is the older `self-hosting-*` project from `/home/ken/projects/core/instant` (server image `instant-server:fidscript`; containers `self-hosting-server-1` / `self-hosting-www-1` / `self-hosting-maven-repository-1`), which `products.yml` routes to. The repo's add-on is what a fresh install runs |
| **observability** | `fidscript_prometheus` (`prom/prometheus:v2.53.0`), `fidscript_cadvisor` (`gcr.io/cadvisor/cadvisor:v0.51.0`, host port 8082, `/:/rootfs` mounts), `fidscript_postgres_exporter` (`prometheuscommunity/postgres-exporter:latest`), `fidscript_loki` (`grafana/loki:3.1.1`), `fidscript_promtail` (`grafana/promtail:3.1.1`), `fidscript_grafana` (`grafana/grafana:11.4.0`, provisioned dashboards + Prometheus datasource) | Metrics, logs, dashboards; published by hostname via Traefik Docker labels (`prometheus./grafana./loki.${DOMAIN}`); the API reads Loki/Prometheus internally (`LOKI_INTERNAL_URL`, `PROMETHEUS_INTERNAL_URL`) and **degrades to empty, never to failure, when absent** | **ABSENT on the live host (per audit brief) — the containers are not running, but the volumes (`fidscript_prometheus_data`, `fidscript_grafana_data`, `fidscript_loki_data`) exist.** Hygiene bug: `GF_SECURITY_ADMIN_USER` is a committed personal Gmail (`docker-compose.addon.yml:166`) |
| **package-manager** | `fidscript_npm_registry_init` (one-shot htpasswd/ownership seeder), `fidscript_npm_registry` (`verdaccio/verdaccio:6.10.5`, :4873), `fidscript_maven_repository` (caddy :8081) | Private npm registry (proxies npmjs.org; `@fidscript-deploy/*` is local-only) + Maven repo for the Instant Kotlin SDK; token/reset static pages from `static/` | **Superseded on the live host**: the production registry is the older `nextmavens-verdaccio` (+ `nextmavens-registry-static`); `products.yml` and the API's `REGISTRY_INTERNAL_URL` still point at those names. The token page (`/-/static/token`) is served by the legacy static container on the live host |
| **whatsapp** | `fidscript_whatsapp_postgres` (pg15), `fidscript_whatsapp_redis`, `fidscript_evolution_api` (`evoapicloud/evolution-api:latest`, :8080), `fidscript_whatsapp_storage` (rustfs, default creds `minioadmin/minioadmin`), `fidscript_whatsapp_frontend` (nginx serving `frontend.dist`, :8090, proxies SaaS routes to `fidscript_api:3001` and channel routes to Evolution), `fidscript_whatsapp_api` (management layer, `--profile management`, :3099, image `fidscript-whatsapp-api:latest` — operator-supplied) | The WhatsApp Business platform (Evolution API channels + console). Config template `whatsapp-api.env.example` (copy to `whatsapp-api.env`; gitignored) | **Runs on the live host as the older-generation `next-mavens-evolution-api` project** (`platform-api` container, network `next-mavens-evolution-api_platform-net`) plus the legacy console `whatsapp-nextmavens`; `products.yml` routes `whatsapp.`/`whatsappapi.` to those legacy containers. The repo add-on is what a fresh install runs |

> **Dual-generation note.** The live host carries *two* generations of the
> product stacks: the committed `fidscript_*` add-on names (this repo) and the
> older `self-hosting-*` / `next-mavens-*` / `platform-*` projects installed by
> their own repos. The API carries name aliases for both
> (`applications/services/application-runtime.service.ts:15-16`:
> `whatsapp: ['fidscript_evolution_api', 'fidscript_whatsapp_frontend',
> 'whatsapp-nextmavens']`, `package-manager:
> ['fidscript_npm_registry', 'nextmavens-verdaccio']`).

---

## 4. The API's feature modules (`apps/api/src/modules/`)

34 feature directories. Cross-referenced against `installer/features/manifest.yml`
(feature ids: `deployment-engine`, `edge`, `data`, `email` = **core**;
`instant`, `whatsapp`, `package-manager`, `app-runtime`, `observability` =
**add-on**).

| Module | What it does |
|---|---|
| `auth`, `app-auth`, `crypto` | Sessions, API keys, magic codes, GitHub OAuth connections, device linking; AES-256-GCM field encryption (`ENCRYPTION_KEY`); JWT rotation with a grace window (`JWT_SECRET[_PREV]_FILE`) |
| `projects`, `overview` | Project CRUD, organizations, the signed-in landing data |
| `deployments` | **The deployment engine**: git-clone / upload / buildpack builds via `docker build` on the host daemon (socket mount), blue-green container cutover published through Traefik Docker-provider labels, image push to the app-runtime registry, GitHub webhook builds, container watchdog |
| `functions` | Edge functions: Node/Python sandboxes (`sandboxed-runner.service.ts`) — throwaway `docker run` containers, network `none` by default or the opt-in `fidscript-functions` egress bridge, caps (1 CPU / 512 MB default, 8 CPU / 8 GB max), handlers persisted on the `fidscript_functions` volume (`FUNCTIONS_PATH=/data/functions`) |
| `email` | The mail platform: Stalwart JMAP admin (mailboxes, aliases, DKIM rotation, SPF/DMARC), per-project domain auto-integration, the Resend-shaped transactional send path (queued via `queues`), webmail SSO links, IP-reputation/`email_ip_reputation` + blocklist sweep, BIMI |
| `instant`, `databases` | Per-project Instant BaaS provisioning (the data plane): create apps on `INSTANT_API_HOST`, credentials, magic-code sign-in, token rotation (`INSTANT_ROTATION_GRACE_MINUTES`), schema import/export, Postgres-backed data |
| `queues` | NATS-backed queue transport (create/publish/consume/ack/retry/dead-letter/stats per project) |
| `realtime` | Socket channels with per-channel access tokens (private channels bcrypt-hashed), presence |
| `domains` | Project domains: DNS record management through Cloudflare (platform token + per-project OAuth), verification TXT, DKIM selectors, MTA hostname, SSL expiry reconciliation |
| `verification` | Domain ownership verification endpoints |
| `storage` | S3 object storage (RustFS/MinIO) per project: buckets, signed URLs (`MINIO_EXTERNAL_ENDPOINT`), Cloudinary + Telegram alternative providers for attachments |
| `registry` | Registry account management: link a platform user to the npm registry, scope rules written into the registry's `config.yaml` + restart, revocation (`REGISTRY_USERDB_FILE`, `REGISTRY_MANAGED_SCOPES`), catalogue sync |
| `mcp` | MCP key management: per-project API keys, permission re-validation, audit log — the enforcement side of the published `mcp-server` tool |
| `ai` | AI assistant + chat over a Gemini provider (`GEMINI_API_KEY[_FILE]`, optional — AI features disabled without it) |
| `marketplace`, `templates` | App marketplace (catalogue, submissions, review) and deployable templates (storage + deployments) |
| `monitoring` | Per-project metrics: Prometheus-backed metrics/alerts/notification channels (reads `PROMETHEUS_INTERNAL_URL`, Loki for logs) |
| `scheduler` | Cron jobs with HTTP actions, headers, resource gating |
| `monitoring`/`logging`/`project-health`/`health` | Metrics, per-project log reads (Loki), health checks (`GET /api/v1/health[/live/ready/email]`) |
| `whatsapp`, `whatsapp-auth` | Evolution API integration: instances, channels, SaaS routes (management layer), WhatsApp auth |
| `infrastructure` | Provisioning primitives: project Cloudflare zone provider, infrastructure secrets/credentials |
| `applications` | **The application catalogue**: discovers installed add-ons from `FIDScript_ADDONS` in the installer `.env` + `docker ps` container-name matching (dual-generation aliases, see §3); the screen that installs/uninstalls apps by driving the installer's own `addons.sh` |
| `installation` | The guided setup: one-time setup token, DNS/proxy/cert/email/health steps, Traefik cert provider (reads `TRAEFIK_ACME_DIR`), serving `/install.sh` (`INSTALL_SCRIPT_PATH`) |
| `events` | The NATS event bus + audit-event consumer (domain events drive route re-publishing, DNS auto-repair, etc.) |
| `redis` | The Redis client wrapper (sessions, locks, backup scheduler) |
| `system` | Docker space management (SpaceGuard: load ceiling + memory margin — `DEPLOY_RESOURCE_LOAD_CEILING`/`MARGIN_MB`), space reclamation, the 6-hour build-GC sweep |
| `audit` | Platform audit log |

---

## 5. Tools & distribution surface

- **Installer**: `installer/scripts/{install.sh (one-line bootstrap), setup-wizard.sh (guided), addons.sh, cloudflare.sh, dns.sh, configure-firewall.sh, health-check.sh, docker-space-maintenance.sh, rotate-jwt-secret.sh, sync-deployment.sh}`; the bootstrap clones `https://github.com/Mkid095/fidscript-deploy.git` (env-overridable `FIDSCRIPT_REPO`) to `/opt/fidscript-deploy` and symlinks `/usr/local/bin/fidscript`.
- **CLI / SDK / MCP / types / events**: published to `https://registry.fidscript.com` (the platform's Verdaccio), installed by operators on their own machines — see EXTERNAL_DEPENDENCIES.md.
- **Instant Kotlin/Maven SDK**: served by the add-on's `fidscript_maven_repository` (caddy, :8081, artifacts uploaded into the volume by the fork repo's CI); on the live host by the older `self-hosting-maven-repository-1` container.
- **Token pages** (`/-/static/token`, `/reset`, `/reset-token`): static HTML in `applications/package-manager/static/`, served on the live host by the legacy `nextmavens-registry-static` container.

---

## 6. Domain-independence scan (summary)

Full results, classifications and the "could a VPS owner point everything at
their own domain with only .env edits?" verdict are in
**EXTERNAL_DEPENDENCIES.md → Domain-independence scan**. The short version:

- **Env-driven (verified):** `PLATFORM_DOMAIN`, `DOMAIN`,
  `PROJECT_SUBDOMAIN_ZONE`, `REGISTRY_PUBLIC_HOST`, `WEBMAIL_BASE_URL`,
  `INSTANT_API_HOST`/`INSTANT_PUBLIC_API_HOST`/`INSTANT_DASH_HOST`,
  `MINIO_EXTERNAL_ENDPOINT`, `PLATFORM_MAIL_HOST`, `SMTP_FROM`,
  `GRAFANA_URL`, `LOKI/PROMETHEUS_INTERNAL_URL`, `APP_RUNTIME_REGISTRY_URL`.
- **Official defaults (fine, overridable):** every compose
  `${VAR:-deploy.fidscript.com}` fallback, the API's
  `config.get('PLATFORM_DOMAIN', …)` defaults, the CLI's
  `DEFAULT_API_URL`/`DEFAULT_REGISTRY_URL`.
- **Accidental hardcoding (portability bugs):** the webmail theme-sharing
  cookie domain `.fidscript.com` (`theme-toggle.tsx:34`, `topbar.tsx:139`),
  the console's baked-in `registry.fidscript.com` / `fidscript.com` snippets,
  `Origin https://whatsapp.fidscript.com` in the WhatsApp `frontend.conf`
  (+ the `frontend.dist/` sitemap), the system-mail logo hotlink to
  `webmail.fidscript.com` (`brand-logo.ts:13`), the Grafana admin user Gmail,
  the DANE contact `admin@fidscript.com` in the DKIM TLS setup.
- **Files that would still need hand-editing on a foreign domain:** the
  committed Traefik dynamic routers (`platform.yml`, `products.yml` —
  fidscript.com/nextmavens.com literals; the wizard only regenerates
  `platform.yml`), the committed static `traefik.yml` (ACME email), the
  `STALWART_JMAP_URL`/`STALWART_SMTP_HOST` 10.0.8.2 pins in compose, and the
  Instant fork's `self-hosting/.env`.

---

## 7. What makes FIDScript FIDScript — the feature surface

For a marketing/docs writer, the differentiating feature list (all shipped in
the platform, each with a screen in the console):

1. **Run it all on one VPS.** A single one-line installer (`curl …/install.sh
   | sudo bash`) turns a bare Ubuntu box into a complete app-hosting
   platform: edge (Traefik + Let's Encrypt), databases, queues, object
   storage, mail, and the control plane — no external SaaS required for the
   core loop.
2. **The deployment engine.** Git-push and file-upload deployments built with
   `docker build` on the host daemon, blue-green cutover with traffic
   verification, automatic URL issuance on the platform's own zone
   (`{slug}.{zone}`) with wildcard TLS on first contact, rollback, and a
   container watchdog.
3. **Your domain, wired automatically.** Per-project domain auto-integration:
   DNS records, SPF/DKIM/DMARC, MX and DKIM-rotation are managed through
   Cloudflare (or manually), so a customer's domain goes live with mail and
   TLS without hand-configured DNS.
4. **A self-hosted mail platform, not a mail relay.** Stalwart MTA/JMAP with
   per-project mail domains, webmail with SSO, BIMI, blocklist-aware warmup
   and IP-reputation dashboards — transactional mail (login codes, alerts)
   rides the platform's own server, never a third party.
5. **A realtime data plane (InstantDB-compatible).** Per-project realtime
   Postgres apps — data, users, permissions, files, websockets — provisioned
   from the console, with schema import/export and token rotation.
6. **Edge functions with real isolation.** Node and Python functions in
   throwaway sandboxed containers: no network by default, an opt-in egress
   bridge, CPU/memory/pid caps, public URLs with CORS.
7. **Private package infrastructure.** The platform's own npm registry
   (Verdaccio) and Maven repository — publish the SDK/CLI, and give a
   customer's internal packages a home that doesn't depend on a public
   registry; registry accounts are linked to platform users with revocation.
8. **WhatsApp Business platform.** Evolution-API channels with per-project
   instances, a web console, and a management layer (projects, keys,
   instances).
9. **Queues, realtime channels, cron, and observability.** Per-project NATS
   queues (with dead-letter + retry), presence channels, scheduled jobs, and
   an opt-in Prometheus/Grafana/Loki/cAdvisor stack with per-project
   metrics, alerts and notification channels.
10. **AI-agent surface.** A Model Context Protocol server (published npm
    tool) with per-project scoped API keys and audit logging, plus a Gemini-
    backed assistant module.
11. **The operator tooling.** A CLI (`fidscript`), a TypeScript SDK, and the
    MCP server — all published from the platform's own registry, so the whole
    stack is dogfooded on itself.
12. **Everything is a first-class project.** Each project gets: deployments,
    an app on the Instant data plane, its own domains + mail, storage buckets,
    functions, queues, cron, monitoring, API keys and MCP keys — one mental
    model from "new project" to production.
