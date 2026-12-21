# FIDScript — Service Dependency Map

> Part of the packaging audit (2026-12-21). Everything below was read from
> `installer/docker/docker-compose.yml`, the add-on compose fragments,
> `installer/docker/traefik/*`, the API source, and the Instant fork's
> `self-hosting/` compose — not from a live host. "Mandatory core" = the
> install cannot run without it; "optional add-on" = merged in only when
> `FIDScript_ADDONS` selects it; "external" = a host process or another
> repository's stack.

---

## 1. Diagram

```mermaid
graph TD
  subgraph host["Host (VPS)"]
    subgraph core["Core compose (fidscript_*) — MANDATORY"]
      traefik["fidscript_traefik<br/>traefik:v3.3 :80/:443"]
      dockertcp["fidscript_docker_tcp<br/>node:20 → docker.sock :2375"]
      api["fidscript_api :3001"]
      dash["fidscript_dashboard :3001"]
      pg["fidscript_postgres (pg16)"]
      pgb["fidscript_pgbouncer :6432"]
      redis["fidscript_redis"]
      nats["fidscript_nats"]
      rustfs["fidscript_minio (RustFS) :9000"]
      stalwart["fidscript_stalwart (mail) 10.0.8.2"]
      lego["fidscript_acme_wildcard (lego)"]
    end

    subgraph addons["Add-on compose fragments — OPTIONAL"]
      i_pg["fidscript_instant_postgres (pg17)"]
      i_srv["fidscript_instant_server :8888"]
      i_con["fidscript_instant_console :3000"]
      i_mvn["fidscript_instant_maven :8081"]
      i_s3["fidscript_instant_storage"]
      evo["fidscript_evolution_api :8080"]
      w_pg["fidscript_whatsapp_postgres"]
      w_redis["fidscript_whatsapp_redis"]
      w_fe["fidscript_whatsapp_frontend :8090"]
      w_api["fidscript_whatsapp_api :3099 (management, profile)"]
      w_s3["fidscript_whatsapp_storage"]
      verdaccio["fidscript_npm_registry :4873"]
      maven["fidscript_maven_repository :8081"]
      registry["fidscript_registry :5000"]
      prom["fidscript_prometheus :9090"]
      loki["fidscript_loki :3100"]
      grafana["fidscript_grafana :3000"]
      cadvisor["fidscript_cadvisor :8082"]
      promtail["fidscript_promtail"]
    end

    subgraph legacy["Older-generation projects on the live host — EXTERNAL to this repo"]
      sh_srv["self-hosting-server-1 :8888 (Instant data plane)"]
      sh_www["self-hosting-www-1 :3000"]
      sh_mvn["self-hosting-maven-repository-1 :8081"]
      platform_api["platform-api :8080 (Evolution API)"]
      w_next["whatsapp-nextmavens :3000 (legacy console)"]
      nv_verdaccio["nextmavens-verdaccio :4873"]
      nv_static["nextmavens-registry-static :80"]
      mcp_host["host MCP bridge :4876"]
      artifacts_host["host artifacts :4877"]
      webmail_host["webmail host process :3100"]
    end

    customer["Customer app containers<br/>(fidscript-{slug}-…, Docker-provider labels)"]
    sandbox["Function sandboxes<br/>(throwaway docker run)"]
  end

  ext_cf["Cloudflare (DNS API + DNS-01 ACME)"]
  ext_le["Let's Encrypt"]
  ext_github["GitHub (OAuth apps, webhooks, git clone)"]
  ext_npmjs["registry.npmjs.org (Verdaccio uplink)"]
  ext_maven_ci["Maven artifacts ← CI of the Instant fork"]

  %% Traefik
  traefik -- "docker provider via" --> dockertcp
  lego -- "DNS-01 TXT" --> ext_cf
  lego -- "issues/renews" --> ext_le
  traefik -- "certs for exact hosts" --> ext_le
  lego -- "publishes wildcard cert" --> traefik

  %% API core deps (all service_healthy in depends_on)
  api --> pg
  api --> pgb
  api --> redis
  api --> nats
  api --> rustfs
  api -- "JMAP/SMTP at 10.0.8.2" --> stalwart
  api -- "docker.sock (builds/runs)" --> customer
  api -- "docker.sock (sandboxes)" --> sandbox
  api -- "EVOLUTION_API_URL :3099" --> w_api
  api -- "network fidscript-instant" --> i_srv
  api -- "INSTANT_API_HOST (default)" --> i_srv
  api -- "LOKI/PROMETHEUS_INTERNAL_URL (optional)" --> loki
  api --> prom
  api -- "registry account link (internal)" --> verdaccio
  api -- "pushes built images (optional)" --> registry
  api -- "writes Traefik dynamic files" --> traefik

  %% Console
  dash -- "API_INTERNAL_URL" --> api
  dash -- "REGISTRY_INTERNAL_URL" --> nv_verdaccio
  dash -- "LOKI/PROMETHEUS" --> loki

  pgb --> pg

  %% Mail — Stalwart is self-contained (its own RocksDB volume; no pg/redis)

  %% Instant add-on
  i_srv --> i_pg
  i_srv --> i_s3
  i_con --> i_srv
  i_srv -- "artifacts served from" --> ext_maven_ci
  i_mvn -- "volume fed by CI" --> ext_maven_ci

  %% WhatsApp add-on
  evo --> w_pg
  evo --> w_redis
  evo --> w_s3
  w_fe -- "SaaS routes" --> api
  w_fe -- "channel routes" --> evo

  %% Legacy (live host)
  sh_srv --> sh_www
  customer -- "data plane" --> sh_srv
  w_next --> platform_api
  verdaccio -- "uplink" --> ext_npmjs

  %% Customer containers / sandboxes
  customer -- "traefik.* Docker labels" --> traefik
  customer -- "Instant app (public host)" --> sh_srv
  customer -- "registry pull" --> registry
  sandbox -- "opt-in egress bridge" --> sandboxnet["network fidscript-functions"]

  %% Host processes
  webmail_host --> stalwart
  webmail_host -- "SSO secret shared" --> api
  mcp_host --> api
  artifacts_host --> rustfs
```

(Read the `self-hosting-*`/`nextmavens-*`/`platform-*` node group as "external,
older-generation, on the live host only" — a fresh install from this repo runs
the `fidscript_*` add-on names instead.)

---

## 2. Who needs whom (text form)

### 2.1 Edge & certificates

| Need | Provided by | Kind |
|---|---|---|
| `fidscript_traefik` discovers customer containers | `fidscript_docker_tcp` (Go Docker client pins API 1.24; the proxy rewrites to v1.41) | **Mandatory core** |
| Traefik issues/keeps certs for the exact product hosts | `letsencrypt-dns` (Cloudflare DNS-01, needs `secrets/cf_api_token.txt`) or `letsencrypt-http` (no CF token) | **Mandatory core** (a resolver; DNS flavour needs Cloudflare) |
| Wildcard cert for every first-level `{slug}.{PLATFORM_DOMAIN}` host | `fidscript_acme_wildcard` (lego, DNS-01 via the **same CF token**); without the token the loop sleeps and the hosts fall back to Traefik's self-signed default cert | Optional-but-practical (core) |
| Cloudflare API (DNS automation) | `secrets/cf_api_token.txt` → `installer/scripts/cloudflare.sh`, the API's `domains` module (per-project OAuth too) | **Optional** for bootstrap; **required** for automatic DNS + wildcard certs |

### 2.2 The API (control plane)

All are `depends_on … service_healthy` in the compose:

- `fidscript_postgres` — **direct** (not pgbouncer) for `prisma migrate deploy` + seed (`DATABASE_URL`/`DIRECT_URL` point at `postgres:5432`);
- `fidscript_pgbouncer` — runtime queries (`DATABASE_URL` is reset to the pgbouncer DSN at entrypoint exit, transaction pooling);
- `fidscript_redis` — sessions/locks/backups;
- `fidscript_nats` — event bus + project queues;
- `fidscript_minio` (RustFS) — S3 objects; public signed URLs use `MINIO_EXTERNAL_ENDPOINT`.
- **Stalwart is *not* in that chain.** It is reached **by static IP `10.0.8.2`** (`STALWART_JMAP_URL=http://10.0.8.2:8080/`, `STALWART_SMTP_HOST=10.0.8.2`), because multi-homed DNS connections get RSTs at the kernel level (compose comment :690-703). Stalwart itself runs on its **own RocksDB volume** — it does **not** depend on the platform postgres or redis (verified: compose :332-335 "no depends_on — Stalwart uses RocksDB on its own volume"). *(The audit brief's "stalwart→postgres+redis" is not what this repo's Stalwart block shows.)*
- **The host Docker daemon via `/var/run/docker.sock`** — the deployment engine `docker build`/`docker run`s customer containers and the function sandboxes (the API container's `group_add: DOCKER_GID` grants the `node` user socket access; the image ships `docker-ce-cli`, buildx, compose plugin, `git`, `unzip`). This is the load-bearing integration: **the API drives the Docker CLI, not an SDK.**
- Optional, degrade gracefully (no `depends_on`, health checks only warn): `fidscript_loki`/`fidscript_prometheus` (`LOKI_INTERNAL_URL`/`PROMETHEUS_INTERNAL_URL` — missing observability ⇒ empty reads, never failure), the Instant data plane (`INSTANT_API_HOST`; without the superuser token file the API "reports Instant as unavailable rather than failing to start"), the app-runtime registry (`APP_RUNTIME_REGISTRY_URL` empty ⇒ push skipped), the WhatsApp Evolution API (`EVOLUTION_API_URL`, override `http://fidscript_whatsapp_api:3099` — note the image-baked default is `:8080`, the compose corrects it), Verdaccio (`REGISTRY_INTERNAL_URL=http://nextmavens-verdaccio:4873` — **points at the older-generation registry container**; a host running the add-on's `fidscript_npm_registry` must override it).

### 2.3 Stalwart (mail)

- Stacks: RocksDB on its own volume; no postgres/redis.
- Needs: the bootstrap `../config/stalwart/config.json` (data-store location only — **missing from this checkout**, and `create_host_path: false` makes its absence a hard compose failure), the `stalwart_admin_token` + `stalwart_credentials` secret files, and firewall-open host ports 25/143/587/465/993 (`configure-firewall.sh`).
- Consumers: the API (JMAP/SMTP at the pinned IP), webmail (JMAP + SSO secret), the `jmap.`/`stalwart-admin.`/`mail.` Traefik routers.

### 2.4 Instant data plane

- Add-on shape (`applications/instant/`): `fidscript_instant_server` → `fidscript_instant_postgres` (pg17, `wal_level=logical`, pg_hint_plan — Instant's change streams are built on logical replication) + `fidscript_instant_storage` (RustFS; `fidscript_instant_init` creates the `instant` and `app-backups` buckets once).
- The **live host** runs the same plane from the separate repo `/home/ken/projects/core/instant` (`self-hosting-with-caddy` compose; image `instant-server:fidscript` built by `build-server.sh`; postgres volume `backend-db`), and the platform's Traefik routes to those container names (`products.yml` → `self-hosting-www-1:3000`, `self-hosting-server-1:8888`, `self-hosting-maven-repository-1:8081`).
- Customer apps' data rides on the public hosts `apiinstant.{PLATFORM_DOMAIN}` / `realtime.` — so **customer app containers → traefik + Instant** (their SDK talks to the public API host; the API itself provisions over the shared `fidscript-instant` network).
- Maven artifacts for the Kotlin SDK are uploaded into the `fidscript_instant_maven` volume by the fork's CI; the container only serves them.

### 2.5 Verdaccio / package-manager

- `fidscript_npm_registry` → its storage/plugins volumes (owned uid 10001; seeded by `fidscript_npm_registry_init`) + **uplink to `https://registry.npmjs.org/`** for anything it doesn't hold (`config.yaml` uplinks).
- The API's `registry` module mutates the registry's `config.yaml` (bind-mounted rw through the `applications/` mount) and restarts the container to honour scope rules.
- `fidscript_maven_repository` (caddy) serves the Kotlin SDK from its volume.

### 2.6 Customer app containers & function sandboxes

- **Customer containers** (`fidscript-{slug}-{id}`): started by the API with `--network fidscript-app` + Traefik labels (`traefik.enable=true`, routers/services; blue-green candidates deliberately carry *no* router labels and are flipped atomically in `dynamic-deployments.yml`). They need: `fidscript_traefik` (routing + TLS, via the Docker provider through `fidscript_docker_tcp`), the Instant data plane public host, optionally the `fidscript_registry` for pulls, and nothing else — they cannot reach the platform's internal services.
- **Function sandboxes**: `docker run` on the API host; network `none` (strict default) or the opt-in `fidscript-functions` bridge (outbound-internet-only egress — it is **not** attached to postgres/mail/minio networks, so a function cannot reach platform internals; but when egress is enabled it *can* reach `fidscript_api:3001` directly, compose comment :681-689). Caps: 1 CPU / 512 MB / 64 pids defaults, 8 CPU / 8 GB max.

### 2.7 Observability

- `fidscript_prometheus` scrapes: the API's `/metrics` (bearer token `observability_prometheus_token`), `fidscript_cadvisor` (host port 8082, mounts `/`, `/var/run`, `/sys`, `/var/lib/docker`), `fidscript_postgres_exporter` (→ `fidscript_postgres`), Traefik's own Prometheus metrics (`--metrics.prometheus=true` on the container command).
- `fidscript_promtail` → `fidscript_loki` (ships `/var/lib/docker/containers` JSON logs); `fidscript_grafana` (provisioned datasource + dashboard) → `fidscript_prometheus`.
- The whole stack is published by hostname via Docker labels (`prometheus.${DOMAIN}`, `grafana.${DOMAIN}`, `loki.${DOMAIN}`) — so it needs `fidscript_traefik` too.

---

## 3. Mandatory-core vs optional vs external (summary)

| Tier | Services | Rationale |
|---|---|---|
| **Mandatory core** | traefik, docker-proxy, api, dashboard, postgres, pgbouncer, redis, nats, minio(rustfs), stalwart, acme-wildcard | `docker compose up` of the core file; the installer's `CORE_SERVICES` wait list (`install.sh:562`); the API's `depends_on` chain |
| **Optional add-on** | instant (6 services), whatsapp (6), package-manager (3), app-runtime (1), observability (6) | Joined only when selected in `FIDScript_ADDONS` (`addons.sh apply`); a missing Loki/Prometheus/Instant degrades features, never the platform |
| **External (host/other repo)** | webmail host process (:3100), Instant MCP bridge (:4876), artifacts host (:4877); the older-generation `self-hosting-*` (Instant), `next-mavens-evolution-api`/`platform-api` (Evolution), `whatsapp-nextmavens` (console), `nextmavens-registry` (Verdaccio + static) | Declared **external networks** in the core compose; upstreams of committed routers; not installable from this repo |
| **External world** | Cloudflare (DNS + DNS-01), Let's Encrypt, GitHub, npmjs.org, the Instant fork's CI (Maven), api.ipify.org | See EXTERNAL_DEPENDENCIES.md |

---

## 4. Dual-generation overlap — what still depends on the legacy services

The live host runs an **older generation** of the product stacks (installed from
their own repos, compose project names = directory names, so containers are
`self-hosting-server-1`, `nextmavens-verdaccio`, `platform-api`,
`whatsapp-nextmavens`, …). Verified dependents of that generation:

1. **Traefik dynamic routers (`products.yml`, committed, "do not edit manually"):**
   - `instant-console` → `self-hosting-www-1:3000`
   - `instant-api` / `realtime.` / `cliinstant.` → `self-hosting-server-1:8888`
   - `maven-repository` → `self-hosting-maven-repository-1:8081`
   - `whatsapp-console` → `whatsapp-nextmavens:3000`
   - `whatsapp-api` (+ `whatsapp.nextmavens.com` 301) → `platform-api:8080`
   - `npm-registry` (+ `registry.nextmavens.com`) → `nextmavens-verdaccio:4873`
   - `npm-registry-{token,reset,reset-token}` and `instant-mcp-on-registry` → `nextmavens-registry-static:80`
   - `artifacts` / `storage.nextmavens.com` → `host.docker.internal:4877`
   - `webmail` → `host.docker.internal:3100`
   - `acme-challenge` → `127.0.0.1:8080`
   ⇒ **as long as this products.yml is the one Traefik reads, the legacy containers are load-bearing: the Instant/WhatsApp/registry product hosts 502 without them.**
2. **API/dashboard env baked in the core compose:** `REGISTRY_INTERNAL_URL=http://nextmavens-verdaccio:4873` (api :498, dashboard :774) — the registry-account link and the console's catalogue fetch take the short way round to the **legacy** Verdaccio, not the add-on's `fidscript_npm_registry`.
3. **WhatsApp service fallback:** the API's `whatsapp.service.ts` falls back to `http://platform-api:8080` (the legacy Evolution container) when the add-on shape isn't the one running; the compose override sets `EVOLUTION_API_URL=http://fidscript_whatsapp_api:3099` (the add-on management layer).
4. **The app catalogue aliases** (`application-runtime.service.ts:15-16`) count *either* generation as "running" — `whatsapp-nextmavens` alongside `fidscript_whatsapp_frontend`, `nextmavens-verdaccio` alongside `fidscript_npm_registry` — so the console's Applications screen is honest across both generations.
5. **External networks**: the core compose declares `self-hosting_self-hosting_default`, `next-mavens-evolution-api_platform-net`, `nextmavens-registry_default` as external (the installer pre-creates them, so a platform-only install still starts).

**Nothing in the mandatory-core path depends on the legacy containers** — core
health, the deployment engine, mail and DNS do not touch them. They matter only
for the *product hosts* in `products.yml` and the two `*_INTERNAL_URL` short-cuts.
Consequently: the committed `products.yml` is a snapshot of the fidscript.com
deployment (its header says the installer substitutes the domain "exactly as it
does for platform.yml"), and a host that installs the new add-ons but keeps the
committed products.yml will route to containers that do not exist there —
either regenerate products.yml for the new container names or delete the file.
