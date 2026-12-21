# FIDScript — Phase 2: Application Registry & Installation Architecture (DESIGN)
**Date:** 2026-12-02 · **Status:** design for review — no code modified
**Input:** `docs/PLATFORM_AUDIT_2026-12-02.md` (evidence base; citations below point into it)

Legend: **[EXISTS]** = already in the codebase · **[NEW]** = to be introduced · **[EXTEND]** = change to existing.

---

## 0. Design principles (from the audit)

1. **One record of truth for *enablement*, one for *outcome*.** Today the installer's `FIDScript_ADDONS` line in `.env` is the only enablement record; the API infers runtime state from container names (`application-runtime.service.ts:13-19`). The design keeps the installer as the *executor* (it owns compose + secrets + DNS), but the **API owns the registry** (definitions, instances, jobs, config, health) and the installer records nothing.
2. **Manifests are the definition layer; the DB is the instance layer; `.env` is a generated artifact.** No data lives in two places. Where something belongs is settled per-field in §8.4.
3. **Fail loud, never default to vendor domains.** Every URL is derived from one installation-specific configuration (`PlatformUrls`, §4). `fidscript.com` appears nowhere as a default.
4. **Installed ≠ container exists.** The terminal state of an install job requires per-service health + secrets provisioned + (best-effort) DNS published (§2, §3).
5. **Idempotent, resumable, restart-proof jobs.** Persisted in the DB, driven by pidfiles, reconciled on API boot (§3).
6. **Reuse over new tables.** Five new models; three existing ones reused; no `ApplicationDefinition` table (definitions are versioned files, not rows) — §8.

---

## A. Architecture diagram (deliverable A)

```
                        ┌────────────────────────────────────────────────────────────┐
                        │                    FIDSCRIPT CONSOLE (Next.js)            │
                        │  Applications screen (§7): catalog, detail page, jobs     │
                        └──────┬───────────────────────────────────┬────────────────┘
                               │ browser → /console/api/v1 proxy    │ build-time defaults only (dev)
                               ▼                                    │
┌─────────────────────────────────────────────────────────────────────────────────────┐
│                          PLATFORM API (NestJS) — THE REGISTRY OWNER                │
│                                                                                     │
│  ┌──────────────────────┐   ┌──────────────────────┐   ┌─────────────────────────┐  │
│  │ ApplicationRegistry  │   │ ApplicationOrchestr- │   │ PlatformUrlsService     │  │
│  │ Service  [NEW]       │   │ atorService  [NEW]   │   │  [NEW] (§4)            │  │
│  │ · ManifestStore      │   │ · dep graph resolve  │   │ · single source: public│  │
│  │   (reads applications/│   │ · job queue+locks    │   │   + internal URLs     │  │
│  │    <id>/addon.yml,   │   │ · step executor       │   │ · fail-loud defaults  │  │
│  │    schema-validated) │   │ · boot reconciliation │   │ · exposed to console  │  │
│  │ · catalog overlay    │   │ · rollback/retry      │   │   via one endpoint    │  │
│  │   (applications.     │   └──────────┬───────────┘   └─────────────────────────┘  │
│  │   catalog.ts [EXTEND]│              │ spawn (shell-runner, existing)             │
│  │ · per-app status     │              ▼                                            │
│  │   (persisted+derived)│   ┌─────────────────────────────────────────────────────┐  │
│  └──────────────────────┘   │ INSTALLER (host-side, bind-mounted rw into API)     │  │
│  ┌──────────────────────┐   │ installer/scripts/addons.sh [EXTEND]                │  │
│  │ HealthProber [EXTEND]│   │ · enable/disable (existing)  · secrets (existing)   │  │
│  │ runtime service      │   │ · update [NEW] · status [NEW] · env-write [NEW]     │  │
│  │ + endpoint probes    │   │ applications/<id>/procedures/*.sh [NEW, optional]  │
│  └──────────────────────┘   └──────────────┬──────────────────────────────────────┘
│  ┌──────────────────────┐                  │ docker compose -f core -f <addon…>
│  │ PostgreSQL (Prisma)  │                  ▼
│  │ InstalledApplication │──►  core compose project (api, dashboard, traefik,
│  │ ApplicationJob/Event│       postgres, pgbouncer, redis, nats, minio, stalwart)
│  │ ApplicationConfig    │    + add-on fragments merged in (instant, whatsapp, …)
│  │ EndpointHealth       │    + add-on external networks (fidscript-instant, …)
│  │ (reuse: Installation │
│  │  Settings/Status,    │
│  │  IntegrationProvider)│
│  └──────────────────────┘
│  Secrets: installer/docker/secrets/*.txt [EXISTS] (Docker secrets, /run/secrets,
│            *_FILE materialization in api-entrypoint.sh [EXISTS])
└─────────────────────────────────────────────────────────────────────────────────────┘
```

Data-flow rules:
- **Definitions** flow one-way: `applications/<id>/addon.yml` → API registry. The API never writes manifests.
- **Enablement/execution** flows: console → API orchestrator → `addons.sh` → compose. No other component mutates containers.
- **URLs** flow: `InstallationSettings` (DB, set once at `/setup`) → `PlatformUrlsService` → (a) API services (replacing the ~40 `PLATFORM_DOMAIN` fallback sites, audit §D1), (b) one console API endpoint, (c) installer templates at install time (`__DOMAIN__` substitution, existing wizard mechanism).
- **Secrets** flow: orchestrator → `addons.sh secrets` → `secrets/<id>_<name>.txt` (0700/0600, permission-audited by `scripts/audit-secret-permissions.sh` [EXISTS]) → Docker secrets + `.env` mirrors (existing `addons.sh:209-219` mechanism).

---

## B. Application manifest specification (deliverable B)

### B.1 Where it lives & format
- **File:** `applications/<id>/addon.yml` **[EXISTS — keep]**. Add a shared JSON schema `applications/manifest.schema.json` **[NEW]** enforced in CI (new job; workflows dir is empty today, audit §F) and in the API's ManifestStore at registry load (drift = registry degrades to "definitions unavailable", logged, never guessed).
- No YAML-Parser dependency needed: extend the existing hand-rolled flat parser (`application-manifest.reader.ts:40-118`, mirrored in `addons.sh:49-103`) to support the nested blocks below, or adopt a small pinned `yaml` dep in the API image — recommend the latter (one dependency, schema validation for free).
- `applications.catalog.ts` [EXISTS] is **re-scoped to presentation only**: icons, console paths, installability, MCP metadata. Everything machine-actionable moves into the manifest (several fields currently split three ways across `addon.yml` + `catalog.ts` + `application-urls.ts` + the deleted `services.tsv` — audit §3.6).

### B.2 Manifest v2 — full field reference

```yaml
# applications/instant/addon.yml — MANIFEST V2 (example from the real app)
id: instant                      # [EXISTS] stable, permanent, kebab-case
title: "Instant BaaS"           # [EXISTS] display name
summary: "…"                   # [EXISTS] description (kept name for compat)
version: 1.4.0                  # [NEW] semver of the *add-on* (images + config together)
category: data                  # [NEW] data | messaging | observability | packaging | runtime | core
source:                         # [NEW] provenance
  images:
    - ghcr.io/instantdb/server:latest
    - ghcr.io/instantdb/postgresql:postgresql-17-pg-hint-plan
    - rustfs/rustfs:1.0.4
  buildable: true               # false ⇒ BYO image (open-source blocker flag, §9)
  byo_image_var: ""             # e.g. whatsapp: WHATSAPP_API_IMAGE
services:                       # [NEW] service definitions (container-level)
  - name: instant-server
    container: fidscript_instant_server   # canonical name [was: hard-coded in 4 files]
    image: ghcr.io/instantdb/server:latest
    health:
      check: http               # http | tcp | command (compose healthcheck already exists on all)
      url: "http://127.0.0.1:8888/live"
      ready: "http://127.0.0.1:8888"
  - name: instant-postgres
    container: fidscript_instant_postgres
    health: { check: command }
  # …storage / init / console / maven services
endpoints:                      # [NEW] the single source of URL knowledge
  public:                       # host label → derived against PlatformUrls at runtime
    - { label: instant,    service: instant-console, port: 3000, console: true }
    - { label: apiinstant, service: instant-server,   port: 8888 }
    - { label: maven,      service: instant-maven,    port: 8081 }
  internal:                     # deterministic docker-DNS names (per-deployment, not domain-derived)
    - { name: api,    target: "fidscript_instant_server:8888", used_by: ["api.INSTANT_API_HOST"] }
networks:
  host_ports: [8888, 3000, 8081]     # [EXISTS]
  external: [fidscript-instant]       # [NEW] created by installer if absent [EXTEND addons.sh]
  api_joins: [fidscript-instant]      # [NEW] which core services attach
storage:                        # [NEW]
  volumes: [fidscript_instant_postgres, fidscript_instant_storage]
  backup: { include: [fidscript_instant_postgres], scope: pg_dump }  # feeds platform-backup service
dns:                            # [NEW] replaces deleted installer/config/services.tsv [audit F4]
  - { host: instant,    type: A, target: SERVER_IP }
  - { host: apiinstant, type: A, target: SERVER_IP }
  - { host: maven,      type: A, target: SERVER_IP }
deps:                           # [NEW] typed dependency graph (§6); replaces bare `requires`/`conflicts`
  requires: []
  optional: []
  infra: [postgres-core-network, traefik]   # core services assumed up (orchestrator runs inside platform)
  external: []                       # third-party SaaS, e.g. { id: github, purpose: "console OAuth" }
  runtime: []                        # needed for a feature, not for install
  conflicts: []
env:                            # [NEW] configuration schema (validated, §5)
  required: []
  optional:
    - { name: INSTANT_SERVER_IMAGE,   kind: image,  default: "ghcr.io/instantdb/server:latest" }
    - { name: INSTANT_CONSOLE_IMAGE,  kind: image,  default: "ghcr.io/instantdb/dashboard:latest" }
    - { name: INSTANT_SUPERUSER_EMAIL, kind: email, default_from: ADMIN_EMAIL }
secrets:                        # [EXISTS, EXTEND]
  postgres_password: { bytes: 32, uid: 999 }
  minio_access_key:  { bytes: 32, exposed_as: INSTANT_MINIO_ACCESS_KEY }   # [NEW] explicit env mirror
  minio_secret_key:  { bytes: 32, exposed_as: INSTANT_MINIO_SECRET_KEY }
  superuser_token:   { bytes: 32, type: token, exposed_as: INSTANT_SUPERUSER_TOKEN,
                      required_for: configured }   # [NEW] gates lifecycle: without it ⇒ CONFIGURATION_REQUIRED
procedures:                     # [NEW] all OPTIONAL — default behaviour is compose bring-down
  # install: procedures/instant/install.sh
  # verify:  procedures/instant/verify.sh     (extra proof beyond container health)
  # health:  procedures/instant/health.sh     (used by periodic prober if richer than endpoint probes)
  # upgrade: procedures/instant/upgrade.sh
  # uninstall: procedures/instant/uninstall.sh
  # on_failure: procedures/instant/rollback.sh
```

### B.3 Examples for the other real applications (condensed; full spec identical)

| App | Notable v2 fields |
|---|---|
| `whatsapp` | `deps.runtime: [platform-api]` (SaaS nginx routes 502 until API up — recorded, not blocking); `services.whatsapp-api: { profile: management, byo_image: fidscript-whatsapp-api:latest, buildable: false }` **[the §9 open-source blocker]**; `secrets.evolution_api_key: { type: token, required_for: configured }`; `storage.backup: pg_dump of fidscript_whatsapp_postgres` |
| `package-manager` | `endpoints.internal: [{ name: registry, target: "fidscript_npm_registry:4873" }]` — **replaces the hard-baked `REGISTRY_INTERNAL_URL=http://nextmavens-verdaccio:4873`** (audit §D2); `env: VERDACCIO_PUBLIC_URL derived from endpoints.public[0] via PlatformUrls`; `secrets.registry_password: { type: htpasswd }` [EXISTS] |
| `app-runtime` | `endpoints.internal: [{ name: image-registry, target: "fidscript_registry:5000" }]`; `deps.runtime: [deployment-engine]` (build engine pushes here); no console |
| `observability` | `deps.infra: [postgres]` (postgres-exporter needs the core DSN); `secrets.grafana_password { uid: 472 }`, `prometheus_token { uid: 65534 }` [EXISTS]; **drop the hardcoded `GF_SECURITY_ADMIN_USER` Gmail** (audit §D6) → admin user = `ADMIN_EMAIL` via env mirror; `endpoints.public: grafana/prometheus/loki` |
| `deployment` (core) | Not an add-on but a **registry entry of `category: core, installable: false`** — core apps get manifest-style definition files too (`applications/core/deployment.manifest.yml`, `applications/core/email.manifest.yml`) so *every* app in the registry has the same shape; core manifests are read-only definitions (no install procedure, `lifecycle: always_installed`). This is what lets the Console Applications screen show the complete platform, matching `applications.catalog.ts`'s `CORE_APPLICATIONS` intent [EXISTS as the idea, NEW as files]. |

### B.4 What this replaces
| Today (audit) | Manifest v2 field |
|---|---|
| `addon.yml` `requires/conflicts` | `deps.{requires,conflicts}` |
| `APPLICATION_CONTAINERS` dual-name table (`application-runtime.service.ts:13-19`) | `services[].container` — **one canonical name; the dual-world aliases die** (§9: legacy external projects become an opt-in env, not code) |
| deleted `services.tsv` DNS rows | `dns[]` |
| `products.yml` hard-coded routers | generated at install from `endpoints.public[]` + `PlatformUrls` (wizard `__DOMAIN__` sed [EXISTS] becomes generation) |
| `INSTANT_API_HOST`/`EVOLUTION_API_URL`/`REGISTRY_INTERNAL_URL` baked compose defaults | `endpoints.internal[]` → installer writes them into `.env` at enable time |
| three-way split of presentation data (`catalog.ts` + `urls.ts` + `products.yml`) | manifest `endpoints` + `catalog.ts` (UI-only overlay) |

---

## C. Lifecycle state machine (deliverable C)

```
                        ┌──────────────┐
        (no DB row)     │ NOT_INSTALLED│ ◄──────────────────────────────┐
                        └──────┬───────┘                                 │
   user clicks Install          │                                        │
        ┌───────────────┐       │   job created, admitted                │
        │ PENDING_      │◄──────┘  (persisted, queued, locks acquired)  │
        │ INSTALLATION  │                                               │
        └──────┬────────┘                                                │
               │ orchestrator starts (jobs table: state=INSTALLING)     │
               ▼                                                        │
        ┌──────────────┐   step failures w/ no rollback  ┌──────────┐  │
        │ INSTALLING   │─────────────────────────────────►│  FAILED  │──┘ (retry from last
        └──────┬───────┘  (probes fail, secrets ok)       └──────┬───┘  complete step)
               │ bringup exit-0 + ALL manifest services healthy
               │ + required secrets provisioned
               ▼
        ┌──────────────┐   required secret/integration missing
        │ INSTALLED    │──────────────────────────────┐
        └──────┬───────┘                               ▼
               │  required config complete        ┌────────────────────────┐
               ▼                                  │ CONFIGURATION_REQUIRED │
        ┌──────────────┐                          └───────────┬────────────┘
        │ CONFIGURED    │◄──────── user completes config ──────┘  (warning banner in UI;
        └──────┬───────┘                                          app usable in degraded mode
               │                                                    if only *optional* items missing)
   ── derived, computed per-request (30s cache) ─────────────────────────
        RUNNING ◄── all services healthy + endpoint probe OK
        UNHEALTHY ◄─ a service unhealthy / probe failing (lifecycle row unchanged)
        STOPPED ◄── user stopped (persisted flag `user_stopped`, derived state suppressed)
        UPDATING ◄── active upgrade job for this app
   ── terminal-ish ──
        UNINSTALLING (job) ──► NOT_INSTALLED (row deleted; volumes per retention choice)
```

**Persisted vs derived — the rule:** *facts the orchestrator performs* are persisted (`lifecycle` column + `user_stopped` + last-job pointer); *observations of the world* are derived (`running/unhealthy/stopped/updating` computed from `docker ps` + compose healthcheck + endpoint probes; the runtime service [EXISTS] keeps doing the raw listing, now keyed off manifest service names instead of the alias table).

**The "never installed because a container exists" rule, concretely.** `INSTALLED` is written only when **all** of:
1. `addons.sh enable` (compose up) exited 0;
2. every service in `services[]` reports `status=healthy` (compose healthchecks [EXIST on every add-on service]);
3. every secret with `required_for: configured` exists on disk (not necessarily *correct* — correctness is CONFIGURED);
4. DNS publish attempted (best-effort; failure = warning recorded in job events, not a failure — matching today's `application-install.service.ts:104-107` posture).
Any of 1–3 failing ⇒ `FAILED` (with rollback step) or `CONFIGURATION_REQUIRED` (if the gap is a missing optional secret). Container existence alone ⇒ still `INSTALLING`.

**Periodic re-derivation:** health prober (extending `application-catalogue.service.ts` + §7) marks UNHEALTHY without touching the persisted lifecycle; a 5×-consecutive-failure counter files an incident event (new `ApplicationInstallationEvent` row, type `health`) but only an operator action changes the row.

---

## D. Dependency-resolution algorithm (deliverable D)

Input: `deps` blocks of all selected apps + core (core = satisfied by definition — the orchestrator runs inside the platform).

```
resolve(selected):
  graph ← {}
  for app in selected ∪ registry:
    graph[app] = { hard: deps.requires ∪ unmet-required-secrets?,
                   optional: deps.optional,
                   infra: deps.infra,
                   external: deps.external,
                   runtime: deps.runtime,
                   conflicts: deps.conflicts }

  # 1. conflict detection (fail fast, before ordering)
  for each pair (a,b) with a.conflicts ∋ b:  → ERROR "X conflicts with Y"

  # 2. topological order over HARD edges only (Kahn)
  queue ← apps with no hard deps
  while queue:
    n ← dequeue (deterministic: category, then id — data apps before consoles)
    order.append(n)
    for m where n ∈ hard(m): decrement in-degree(m)
  if len(order) < len(selected):  → CYCLE DETECTED → ERROR with the cycle printed
    (impossible by construction today: no add-on requires another add-on;
     the check exists so the graph stays honest when that changes)

  # 3. class handling
  infra:    verify each named core service healthy NOW (prober);
            missing ⇒ abort with "core prerequisite not up" (never try to install core from an app)
  optional: missing ⇒ WARN "X will run degraded without Y" + record in job events; install proceeds
  external: missing credentials ⇒ install proceeds; app lands in CONFIGURATION_REQUIRED;
            UI lists exactly which credentials (from manifest `secrets.required_for`)
  runtime:  recorded as a note on the app record ("needs platform-api for SaaS routes;
            until it is up, those routes 502") — never blocks
  # 4. secrets-first: generate all secrets for all apps in `order` before any compose up
  #    (ids are stable; addons.sh secret generation is only-if-missing [EXISTS] → idempotent)
  # 5. compose up is ONE merged command over `order` (addons.sh apply already merges -f
  #    fragments [EXISTS addons.sh:281-291]) — per-app `up` is never needed,
  #    except when an app's `procedures.install` is a custom script.
return order
```

**"Cannot install until another app is operational":** because hard edges are intra-add-on only, and the *operational* signal of a dependency is its services-healthy (not container-exists, §C), the orchestrator runs steps as **stages**: stage k = {apps whose hard deps all sit in earlier stages and are `CONFIGURED/INSTALLED`}. If stage k's app is a custom-procedure app, its install script runs *after* stage k−1 reports healthy, with a bounded wait + retry (default 3 × 30s), then proceeds or fails the job at that step (retryable from that step, §3.5).

---

## E. Installation orchestration (deliverable E)

### E.1 Components
| Component | Status | Responsibility |
|---|---|---|
| `ApplicationOrchestratorService` | NEW | admits jobs, runs the state machine, drives steps; the ONLY writer of `lifecycle` |
| `ApplicationJobStore` (DB) | NEW | durable jobs (§8) — replaces in-memory `application-jobs.service.ts` |
| `ProcedureRunner` | NEW | spawn via existing `ShellRunnerService` [EXISTS], records pid in `job.pidfile`, streams output to a job log file under `installer/logs/jobs/<jobId>.log` (host-persisted, survives API restarts), truncates like today's 20 KB tail [EXISTS behaviour] |
| `BootReconciler` | NEW | on API `onApplicationBootstrap`: scan active jobs → pidfile alive? reattach (resume streaming) : step-retry or mark FAILED+rollback-hint |
| `JobLocks` | NEW | one active job per app: unique partial index `WHERE state IN ('PENDING','RUNNING')` [DB-level, works without Redis]; platform-wide serialize compose commands via the existing Redis-lock pattern (`domain-recon:scheduler:lock` [EXISTS]), DB-advisory-lock fallback in degraded mode |
| `addons.sh` verbs | EXTEND | `enable`/`disable` [EXIST]; new: `secrets <id>` (extract from cmd_enable), `status <id>` (per-service health JSON from `docker inspect`), `update <id>` (re-apply with new image/env, `--force-recreate` scoped to the app's services), `env-write <id> <KEY=VAL>` (single-key .env write, §5.3) |
| `addons.sh --no-recreate` | EXISTS | still used — API lives inside the project (audit §3.4); `update` additionally passes `--scale`/`--service` targeting so unrelated services (including `fidscript_api`) are never recreated |

### E.2 Job lifecycle (one install job, step by step)
```
PENDING → (lock acquired, prerequisites snapshot written) → RUNNING
  steps: prereq-check → secrets → networks → compose-up(stage k) →
         health-wait (per manifest services[].health, 300s cap as today [EXISTS]) →
         dns-publish (best-effort) → config-seed (default env values, §5) →
         VERIFY (procedures.verify if present, else endpoint probe) → INSTALLED/CONFIGURED
any step ✗ → step-retry (≤2, only idempotent steps: secrets/networks/compose-up/health)
             → then procedures.on_failure if defined, else compose-scoped rollback
               (addons.sh disable <id> [EXISTS behaviour, install.service.ts:124-135]
               + delete secrets generated THIS job + .env keys written THIS job)
             → state FAILED, job persisted with failing step + log pointer
```
**Duplicate prevention:** admission is `INSERT … WHERE NOT EXISTS (active job for app)` — a second click 409s with the live job id (UI then attaches to it).
**Safe retry:** jobs are resumable at step granularity (`job.step` column); retried steps are only the idempotent set; rollback is a job step, never a silent side effect.
**Restart survival:** job row + pidfile + host log file; BootReconciler (§E.1) makes a crashed/spawned-during-restart job either *reattached* (child still alive) or *resumed from `step`*.

### E.3 Uninstall / stop / restart / upgrade (deliverable J, mechanics)
- **stop/restart:** quick-ops, no job row; direct `docker stop/start/restart <services of the app>` (scoped by manifest service names [NEW knowledge]), recorded as events. `user_stopped=true` persisted so the derived-state engine shows STOPPED, not UNHEALTHY.
- **upgrade:** `addons.sh update <id>`: snapshot current image tags + config digest → apply new manifest version's images/env → `up -d --force-recreate` *scoped to the app's services only* → health-wait → on failure: restore snapshot image tags + config, scoped recreate, mark job FAILED-ROLLED_BACK. Data volumes are untouched by design (separate `storage.migrate` procedure hook for apps whose schema needs it — none today; the hook exists).
- **uninstall:** dep check (block if another installed app `requires` it) → `addons.sh disable` → DNS delete (manifest `dns[]`, with `retain_dns` flag) → secrets: keep files, mark orphaned → volumes: two UI choices — **retire** (default: stop, keep volumes, state NOT_INSTALLED-RETAINED so a reinstall is instant) vs **purge** (explicit `docker volume rm`, confirm-with-typed-app-name in UI).

---

## F. Domain & URL management (deliverable G)

### F.1 Single authoritative source
```
┌─────────────────────────────────────────────────────────────────┐
│ PLATFORM CONFIGURATION  (persisted, set ONCE at /setup;        │
│  changeable only via a new "repoint" flow with explicit re-    │
│  publish of all DNS/certs — see below)                          │
│   · domain        e.g. app.example.io        (no default,      │
│                   required, validated at /setup)               │
│   · scheme        https (default; http only for LAN flag)     │
│   · server_ip     A-record target                       │
│   · dns_provider  cloudflare | manual                     │
│  Storage: EXTEND InstallationSettings (exists [audit §2],      │
│   versioned via InstallationSettingsVersion [EXISTS]) with a   │
│   validated `platform` object. No new table.                  │
└──────────────┬──────────────────────────────────────────────────┘
               ▼
┌─────────────────────────────────────────────────────────────────┐
│ PlatformUrlsService [NEW] — the ONLY reader of that object.     │
│ Every one of today's ~40 `configService.get('PLATFORM_DOMAIN',  │
│ <3 different fallbacks>)` sites [audit §D1] collapses to:       │
│   urls.platform()  → https://app.example.io/                    │
│ Derived, per-call, cached:                                      │
│   console        https://{domain}/                              │
│   api            https://{domain}/api        (+ api. host)      │
│   webmail        https://webmail.{domain}/                      │
│   registry       https://registry.{domain}/   (if package-mgr  │
│                        installed; else UNAVAILABLE — no URL)    │
│   app(sub)       https://{slug}.apps.{domain}/    [EXISTS logic]│
│   app-endpoints  label×{domain} from every manifest             │
│                    endpoints.public[] (instant→instant.{domain})│
│   webhook-base   https://{domain}/api/v1/webhooks               │
│   oauth-callback https://{domain}/api/callback/{provider}      │
│ INTERNAL (separate namespace, docker-DNS, never domain-derived): │
│   internal.stalwartJmap  fidscript_stalwart:8080                │
│   internal.instantApi    fidscript_instant_server:8888          │
│   internal.evolutionApi  fidscript_whatsapp_api:3099            │
│   internal.npmRegistry   fidscript_npm_registry:4873            │
│   internal.imageRegistry fidscript_registry:5000                │
│   internal.postgres/redis/nats/minio … (compose service names)  │
│   Sourced from manifest endpoints.internal[] — NOT baked in     │
│   compose. Installer writes them into .env at enable time.     │
└─────────────────────────────────────────────────────────────────┘
```
**Rules:**
1. No default domain anywhere in code. Unconfigured ⇒ `PlatformUrlsService` throws `PlatformNotConfigured` (fail-loud, like JWT/encryption keys [EXISTS pattern]); the only place a fallback may exist is *dev-only* test envs.
2. **Public vs internal separation is structural** (two namespaces in one service), answering audit §4's registry question: a "URL registry" is a service + one persisted config object, consumed by API modules, by one console endpoint (`GET /api/v1/platform/urls` [NEW] — console stops using `host ? https://host : 'https://fidscript.com'` inference [audit §2] and build-baked args for anything dynamic), and by the installer at enable time.
3. **Repointing an installation to a new domain** is a first-class, explicit job: re-validate → re-publish all DNS (manifest `dns[]` + domain module [EXISTS]) → regenerate traefik templates + ACME → restart traefik → verify certs → update stored config. It is *never* a silent env edit.
4. Kill list (audit §D, all resolved by this design): `provisioning.service.ts:59-68` hardcoded zone → `urls.app(slug)`; `node-buildpack.provider.ts:359` → `urls.registry()` or fail; `organization.service.ts:323` APP_URL → `urls.platform()`; registry console/CLI constants → `urls.registry()`; `products.yml`/`platform.yml` templates → generated from manifests + `urls`; `nextmavens-verdaccio`/`platform-api`/`self-hosting-*` internal names → manifest internal endpoints (legacy external projects become an explicit opt-in env, §9).

---

## H. Application configuration & secret management (deliverable H)

### H.1 The five layers (audit §5 question, answered)
| Layer | Owner | Storage | Change path |
|---|---|---|---|
| **Platform-wide** (domain, admin email, invite keyword, backup crons) | installer → DB | `InstallationSettings` + version rows [EXISTS] | `/setup` + Settings UI; versioned; re-publish side effects explicit |
| **Application settings** (per-app non-secret values: image overrides, ports, public URL vars, superuser email) | orchestrator | `ApplicationConfiguration` (DB, JSON per app, schema-validated against manifest `env[]`) [NEW] | Applications UI; validated *before* persistence; applied via `env-write` (below); previous version kept for rollback |
| **Integration settings** (Cloudflare token/OAuth, GitHub, Gemini, Telegram, per-app secret references) | API | `IntegrationProvider` rows + CryptoService-encrypted values [EXISTS patterns] | integrations screen [EXISTS]; connection-test per provider [EXISTS pattern `platform-credentials.service.ts`] |
| **Infrastructure settings** (compose topology, networks, pgbouncer, traefik static config) | installer | generated files (`.env`, compose fragments, `traefik.yml`) | installer jobs only; **API never hand-edits files** (it invokes `addons.sh` verbs) |
| **Secrets** (postgres/redis/minio/jwt/encryption + per-app: htpasswd, tokens, keys) | generator → files | `installer/docker/secrets/*.txt` (0700/0600, audit-scripted [EXISTS]) + Docker secrets + `*_FILE` materialization [EXISTS]; API-side secret *values* encrypted at rest via CryptoService [EXISTS] | generated at install (idempotent only-if-missing); rotated via dedicated jobs (JWT rotation [EXISTS `rotate-jwt-secret.sh`] generalized to per-app: new value → scoped restart → verify → keep old for the app's rotation window if it supports dual-secret) |

### H.2 Validation & apply without clobbering
- **Schema:** each manifest's `env[]` is a zod-able schema (`kind`: url|port|email|image|token|password|domain|path, `default`, `default_from`, `pattern`). The UI renders a form from it; the API validates server-side; invalid ⇒ not persisted, error listed per-field (audit §7 "identify configuration errors").
- **No whole-file regeneration** (the F7 clobber bug, audit §F): apply = `addons.sh env-write <id> KEY=VALUE` — a **single-key** read-modify-write of `.env` (or `.env.<id>` app-file when a value is app-exclusive), with the key's value recorded in `ApplicationConfiguration` so DB and file can be diffed. A `config digest` column on `InstalledApplication` detects drift (file edited by hand outside the platform) and the UI shows "out-of-band change detected" instead of silently overwriting.
- **Versioning & rollback:** every apply writes a new `ApplicationConfiguration` version row (previous kept, `InstallationSettingsVersion`-style [EXISTS pattern]); rollback = re-apply previous version's keys + scoped recreate.
- **Secrets never enter these files in plaintext beyond the existing pattern**: env-mirrored secrets (`exposed_as`) are the *generated* values written once; config changes never touch secret files (secrets have their own rotate job).

---

## I. Console UI workflow (deliverable I)

### I.1 Applications screen (extends `settings/applications/page.tsx` [EXISTS])
```
┌ Applications ────────────────────────────────────────────────────────────────┐
│ Platform            INSTALLED (4)          AVAILABLE (3)                    │
│ ┌───────────────┐ ┌──────────────────────────────────────────┐ ┌─────────┐ │
│ │ Deployment ⚙  │ │ Instant BaaS        1.4.0   ● Running    │ │ WhatsApp│ │
│ │ core, always   │ │ data · instant.domain · apiinstant.domain│ │ avail.  │ │
│ └───────────────┘ │ deps: — · secrets: 2/2 · config: ✓       │ └─────────┘ │
│ ┌───────────────┐ │ [Health] [Logs] [Configure] [Upgrade]     │ ┌─────────┐ │
│ │ Email (Stalwart)│ │ 3 services healthy · DNS published · last… │ │ Observab│ │
│ │ core, always   │ └──────────────────────────────────────────┘ │ avail.  │ │
│ └───────────────┘   WhatsApp platform  ● Config required       │ ┌─────────┐ │
│  (status dots from derived-state engine, 30s poll/SSE)         │ │ PkgM-   │ │
│                                                               │ │ gr avail│ │
└────────────────────────────────────────────────────────────────────────────────┘
```
- Available cards: title, version, category, one-line summary (manifest), requirements chip (ports / secrets / external creds / deps).
- Installed cards: version, derived state dot (Running/Unhealthy/Stopped/Config required/Updating), endpoint links (from `urls` + manifest public endpoints), action menu.

### I.2 Application detail page (new route `settings/applications/[id]`)
```
┌ instant — Instant BaaS ─────────────────────────────────────────────────────┐
│ 1.4.0 · data · INSTALLED/CONFIGURED (derived: ● Running)                   │
│ [Health] [Logs] [Config] [Jobs] [Danger]                                   │
│                                                                            │
│ Overview        Endpoints & URLs            Configuration                  │
│ summary text     instant.example.io   (console)  [open]      superuser ✓   │
│ category/source  apiinstant.example.io        (api)        image overrides │
│ installed 2026-12-02  12:14   by: operator    maven.example.io  [open]    │   default ✓
│                                                                         │
│ Services          Dependencies            History                        │
│ instant-server   ● healthy (probe 2s ago)  none required                 │
│ instant-postgres ● healthy                 optional: —  external: —      │
│ instant-storage  ● healthy                runtime: platform-api (SaaS)  │
│ instant-console  ● healthy                 Jobs: #42 install ✓ (log)    │
│ instant-maven    ● healthy                   #41 upgrade rolled-back ⚠  │
│                                                               │
│ Requirements panel (on FAILED / CONFIG-REQUIRED states, auto-opened):    │
│ ✗ missing: INSTANT_SUPERUSER_TOKEN  [Generate & store secret]  [Retry verify]│
│ ⚠ degraded: no observability add-on ⇒ metrics not scraped               │
└────────────────────────────────────────────────────────────────────────────┘
```

### I.3 Install workflow (the happy path)
1. Card → detail → **Install** → modal: dependency report (resolved graph, what will be auto-installed), port-conflict check (`ss -tln` via manifest `host_ports` [EXISTS check]), secrets to be generated (names only, never values), DNS records to be published (from `dns[]`, with the Cloudflare/manual split).
2. **Confirm** → job admitted (409-attach if one is active) → page switches to **live job console**: step checklist (pre-reqs ✓ secrets ✓ networks ✓ compose-up … health-wait ⏱ 1:42), streaming log tail (existing SSE streaming pattern, `shell-runner` streaming [EXISTS]), progress % of steps.
3. Terminal states: success → card state animates INSTALLED/CONFIGURED + endpoint links light up; failure → red step + error + log link + **[Retry from failing step]** / **[Rollback]** (rollback runs and reports) / [View full log].
4. CONFIGURATION_REQUIRED → banner on the card + "Complete setup" deep link to the Configuration tab (missing items list, one action each: *generate secret / connect integration / set value*).

### I.4 Operational actions (menu, per-state availability)
| Action | State shown in | Mechanism |
|---|---|---|
| Health (run probe now) | all installed | prober, result toast + history |
| View/restart/stop services | running/failed | scoped `docker` verbs (E.3), `user_stopped` flag |
| Configure | config-required/installed | §H form |
| Upgrade (n available when manifest version > installed) | installed | E.3 upgrade job |
| Uninstall (retire / purge data) | any | E.3, typed confirmation |
| Logs / job history | all | §E job console |
| Dependency errors | any | panel listing unmet optional/external items |

---

## §8. Database design (deliverable F)

### 8.1 New models (schema `platform`, mirroring the 17-schema convention [EXISTS])
```prisma
model InstalledApplication {
  id             String   @id            // = manifest id, permanent
  version        String                     // manifest version at install
  manifestHash   String                     // drift detection vs applications/<id>/addon.yml
  lifecycle      String    @default("INSTALLED")   // persisted states only (C)
  userStopped    Boolean   @default(false)
  configDigest   String?
  installedAt    DateTime
  updatedAt      DateTime
  config         ApplicationConfiguration?
  lastJob        ApplicationInstallationJob?
  @@schema("platform")
}
model ApplicationConfiguration {            // §H — per-app, versioned
  id         Int      @id @default(autoincrement())
  appId      String   @unique
  values     Json                     // non-secret env values, schema-validated
  secretRefs Json                     // names of secret files this app consumes (never values)
  previousId Int?                     // one-step rollback pointer (chain via rows)
  createdAt  DateTime
  @@schema("platform")
}
model ApplicationInstallationJob {
  id          String   @id              // uuid
  appId       String
  kind        String                     // install|configure|upgrade|uninstall|restart|stop
  state       String                     // PENDING|RUNNING|SUCCEEDED|FAILED|ROLLED_BACK|CANCELLED
  step        String                     // current step id (resume point)
  stepIndex   Int      @default(0)
  pidfile     String?
  logPath     String?                    // installer/logs/jobs/<id>.log
  error       String?
  createdAt   DateTime; startedAt DateTime?; finishedAt DateTime?
  activeLock  Boolean @default(false) @unique   // one active job per app (§E.1)
  events      ApplicationInstallationEvent[]
  @@index([appId, createdAt(sort: Desc)])
  @@schema("platform")
}
model ApplicationInstallationEvent {       // append-only history (jobs + state transitions + health incidents)
  id      BigInt @id @default(autoincrement())
  appId   String; jobId String?; ts DateTime @default(now())
  type    String                     // step-start/step-done/state-change/health-incident/config-apply/rollback
  detail  String?
  @@index([appId, ts])
  @@schema("platform")
}
model ApplicationEndpointHealth {          // last + bounded history of probes (§C derived layer)
  id      String @id                   // <appId>:<endpoint-name>
  appId   String; name String
  ok      Boolean; detail String?; checkedAt DateTime
  consecutiveFails Int @default(0)
  @@unique([appId, name])
  @@schema("platform")
}
```
### 8.2 What is deliberately NOT a table
- **`ApplicationDefinition`** — definitions are versioned manifest files; a DB copy would be a second source of truth (violates §0.1). The registry reads files + caches with hash.
- **`ApplicationDependency`** — edges live in manifests (`deps`); the graph is computed, not stored (store it and it rots the moment a manifest changes).
- **`ApplicationVersion`** — installed version = column on `InstalledApplication`; *available* versions = manifest `version` (compose add-ons) or the registry catalogue for npm-distributed apps (`registry-catalogue.service.ts` [EXISTS]). No release catalog table needed.
- **`ApplicationEndpoint`** — endpoints are derived (manifest `endpoints[]` × `PlatformUrls`/docker-DNS); only their *health* and *overrides* are stored (`ApplicationEndpointHealth` + config values).
### 8.3 Reused [EXISTS]: `InstallationStatus/Operation/Settings/SettingsVersion` (platform-level, keep as is — they're the *platform* install, not apps), `IntegrationProvider` (integrations layer, §H), `PlatformEvent` + events module (jobs emit typed events on the existing bus).
### 8.4 Storage placement, settled per kind of data
| Data | Home | Why |
|---|---|---|
| Definition (deps, services, endpoints, schemas, procedures) | **manifest files** | versioned with the code, CI-validated, readable; API is a consumer |
| Instance (is it installed, which version, lifecycle, digests) | **DB** `InstalledApplication` | survives manifest edits; the platform's record of its own state |
| App config values (non-secret) | **DB** `ApplicationConfiguration` | validated+versioned+auditable; pushed to files on apply |
| Secrets | **files** `installer/docker/secrets/` (existing) + encrypted DB rows (existing pattern for project-level) | Docker needs files; API encryption pattern already exists; never both for the same value |
| Infra values compose interpolates | **generated `.env`** (installer-owned, single-key writes only) | compose reads it; hand-edits detected via digest drift |
| Transient (jobs, logs, events, health cache) | DB + host log files | logs on disk (unbounded growth guarded by retention, platform-backup patterns) |

---

## §9. Open-source / self-hosting gaps in the *applications themselves*

Self-hostability verdict per app (all compose add-ons use public images [VERIFIED in audit §E]):
| App | Independently distributable? | Blocker | Solution |
|---|---|---|---|
| instant, app-runtime, observability, package-manager | **Yes** | none (public ghcr/DockerHub/rustfs images) | — |
| deployment, email (core) | Yes | API image must ship migrations (audit P0-1) and build context (P0-2) — Phase 1 | Phase 1 fixes |
| **whatsapp (management layer)** | **NO** | `fidscript-whatsapp-api:latest` is built from a *private sibling repo* (`apps/whatsapp-api`, excluded from the workspace; in-repo source incomplete, addon comment [audit §2.1]); `push-to-production.sh` hardcodes the sibling path + secrets file | **Decision (pick one, flag for review):** (a) **re-include the management-layer source in this repo** (back into the pnpm workspace) and make `procedures.install` build the image on the host — fully self-contained, recommended; (b) publish a public image (ghcr) and set `source.byo_image_var` — one less build for users, image is the artifact; (c) keep BYO-image: manifest declares `buildable: false`, install *succeeds* for the Evolution-API channel layer (public image), the management layer becomes an **optional component** with an explicit "bring your own image" instruction. Until decided: install degrades to (c) automatically — Evolution works standalone, management layer is opt-in. |
| instant MCP package (`@fidscript/instant-mcp`) | Yes, *with a registry* | published to `registry.fidscript.com` [audit §3] | `urls.registry()` makes the install command instance-specific; with no package-manager add-on installed, the UI says so instead of printing a foreign URL |
| Any app | DNS provider | Cloudflare is the only wired DnsProvider (GoDaddy/Namecheap classes exist, factory not wired [audit §6]) | manifest `dns[]` + `InstallationSettings.dns_provider=manual` already covers non-CF installs (records printed); wiring a second provider is a Phase-5 item, not a blocker |

---

## K. Migration strategy from the current architecture (deliverable K)

All steps are additive; each leaves the platform bootable (no big-bang). Order follows dependencies:

1. **M0 — definitions canonical (1–2 d).** Manifest v2 fields + `manifest.schema.json` + CI validation; ManifestStore pointed at `applications/` (fixes the deleted-`installer/addons/` read, audit P1-5); `dns[]` replaces `services.tsv` (restores the wizard's dead DNS step); legacy dual-name table deleted, canonical names in `services[]`.
2. **M1 — platform config (2 d).** `InstallationSettings.platform` object + `PlatformUrlsService`; replace the ~40 fallback sites in one mechanical pass (search `PLATFORM_DOMAIN` + the three fallback strings); `products.yml`/`platform.yml` generated at install from manifests+urls; internal endpoints written by `env-write` instead of baked compose defaults (retire `nextmavens-verdaccio`, `platform-api`, `self-hosting-*` defaults — legacy hosts become opt-in env vars documented in the ops runbook).
3. **M2 — instances & jobs (3–4 d).** Prisma migration: `InstalledApplication` + job/event/health tables; backfill job: for each add-on enabled in `FIDScript_ADDONS` + each detected by runtime names → create rows (lifecycle from the existing detection, health from one probe pass); orchestrator takes over `application-install.service.ts` (same UX, now durable + step-tracked); BootReconciler on.
4. **M3 — config layer (3 d).** `ApplicationConfiguration` + UI forms + `env-write` (single-key); `.env` clobbering eliminated (install.sh stops regenerating whole files, audit P1-8); drift digest.
5. **M4 — console (3–4 d).** Applications screen per §I; jobs console (SSE reuses existing streaming); danger-zone flows.
6. **M5 — ops (2 d).** `addons.sh update/status/secrets` verbs; upgrade/uninstall/stop/restart jobs; secret-rotation generalization; backup extension per manifest `storage.backup` (platform-backup service [EXISTS] gains app-scoped dumps).
7. **M6 — open-source closeout (decision-dependent).** whatsapp management layer per §9; registry-URL instance-ization complete; fresh-VM CI install test (the acceptance gate of the whole phase).

Legacy external projects (`self-hosting`, `nextmavens-*`): **not migrated, retired** — they remain operable on the vendor host via the documented opt-in env vars; the shipped default world is single-generation (`fidscript_*` names only).

---

## L. Prioritized implementation roadmap (deliverable L)

| Phase | Contents | Deps | Exit gate |
|---|---|---|---|
| **L0** (pre-work, audit Phase 1 items) | P0 bootstrap fixes: migrations into API image, repo-relative build context, restore/generate `installer/config/*`, secret scrub+rotate | — | fresh VPS reaches `/setup` with schema+seed, all core healthy (automated smoke job) |
| **L1** | M0+M1: manifest v2, ManifestStore, PlatformUrls, template generation | L0 | `grep fidscript.com` in non-test/non-doc source ≈ 0; a domain-`example.io` install prints zero foreign URLs anywhere |
| **L2** | M2+M3: registry tables, orchestrator, durable jobs, BootReconciler, config layer | L1 | kill API mid-install → job resumes/retries on boot; duplicate install click 409s; config apply never rewrites unrelated `.env` keys (diff test) |
| **L3** | M4+M5: console UX + full lifecycle ops (upgrade/stop/restart/uninstall/rotation/backup scope) | L2 | §M test scenarios T1–T9 green |
| **L4** | §9 whatsapp decision + open-source packaging, CI hardening, repoint job (domain migration) | L3 | a stranger's VPS + domain + non-CF DNS installs any subset of apps, end-to-end, from the public repo, in one session |

---

## M. Acceptance criteria & test scenarios (deliverable M)

**Invariants (asserted in every e2e):** no vendor-domain string in any generated artifact on a non-fidscript install; no app row exists without a passing health gate; no active job survives an API restart un-reconciled; `.env` diffs after any apply are single-key; secrets files always 0600/0700.

| # | Scenario | Steps | Pass |
|---|---|---|---|
| T1 | Fresh install | blank VM → L0 gate | `/setup` reachable; core healthy; schema+seed applied |
| T2 | Install via UI with deps | select observability (infra-dep: core postgres) | job stages in order; services healthy; `lifecycle=INSTALLED` written only after health |
| T3 | Missing optional credential | install whatsapp w/o `EVOLUTION_API_KEY` | state `CONFIGURATION_REQUIRED`; banner lists the one item; generate-secret action flips to CONFIGURED |
| T4 | Container-exists trap | stop an app's services, force row to INSTALLED manually | derived state shows STOPPED/UNHEALTHY, never "installed-and-healthy" |
| T5 | Restart survival | `kill -9` the API mid-install | BootReconciler reattaches or resumes at `job.step`; retry idempotent; no double-compose-up |
| T6 | Duplicate ops | two operators click Install on the same app | second gets 409 + attaches to live job |
| T7 | Rollback | fail upgrade with a broken image tag | snapshot restored, scoped recreate, job `ROLLED_BACK`, data volume byte-identical |
| T8 | Uninstall data policy | uninstall whatsapp (retire) then reinstall | volumes reused, seconds to healthy; purge path requires typed name + dep check (no blockers) |
| T9 | Domain repoint | change `platform.domain` to a new zone | repoint job: DNS re-published (all `dns[]` rows), traefik regenerated, certs, verify; old records cleaned |
| T10 | Open-source independence | clone on a machine with no access to private infra, install {instant, package-manager, observability} | 100% green; whatsapp install stops at the documented byo-image gate (if decision (c)) |
| T11 | Config drift | hand-edit `.env` key outside the platform | UI shows out-of-band-change badge; next apply reconciles explicitly (never silently overwrites) |

---

*Companion document: `docs/PLATFORM_AUDIT_2026-12-02.md` (evidence). This design references it throughout; nothing in this document has been implemented.*
