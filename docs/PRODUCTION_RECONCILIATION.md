# FIDScript Production Reconciliation

**Host:** fidscript.com VPS (`SERVER_IP=72.61.89.110`), live production host
**Audit date:** 2026-12-21 · **Method:** read-only (`docker ps -a`, `docker inspect`, `docker volume ls`, `docker system df -v`, `psql \l`, `du`/`df`, host greps). No containers were started/stopped; no volumes touched; no files under `/opt` or any `.env` written to.
**Checkouts:** live compose checkout `/opt/fidscript-deploy` (git HEAD `5e38073`, shallow clone, 8+ commits behind the source-of-truth repo `/home/ken/projects/apps/fidscript-deploy` HEAD `96adba4`); Instant stack from **external repo** `/home/ken/projects/core/instant`.

## 0. Host-level facts

| Command | Observed |
|---|---|
| `df -h /` | 96G total, **89G used (93%)**, 7.4G free — single root filesystem, everything (containers, volumes, checkouts) lives on it |
| `docker system df` | Images 12.5GB · 31 containers · **Local volumes 11.85GB** (6.11GB reclaimable = orphaned observability) · **Build cache 25.54GB** |
| `docker ps -a` | **31 containers, all `Up`, 0 exited/stopped** |

Three generations of stacks run side by side, plus host-level systemd services:

| Generation | Compose project(s) | Containers |
|---|---|---|
| A. Main fidscript platform | `docker` (file `/opt/fidscript-deploy/installer/docker/docker-compose.yml`) | 11 infra + 5 customer apps |
| B. Instant data plane | `self-hosting` (file `/home/ken/projects/core/instant/self-hosting/docker-compose.with-caddy.yml`) | 4 compose + 1 bare (`self-hosting-rustfs-1`) |
| C. Evolution/WhatsApp ("Viventure") | `next-mavens-evolution-api` (compose file **no longer present on host**) | 4 |
| D. npm/maven registry | `nextmavens-registry` (file `/opt/nextmavens-registry/docker-compose.yml`) | 2 |
| E. Ad-hoc leftovers | none (bare `docker run`, restart policy `no`) | 3 broken traefiks |
| Host (non-container) | systemd | webmail (Next.js :3100), instant-mcp-http (:4876), maven/registry caddies, 2 crons |

---

## 1. Container inventory

### A. Main fidscript stack — compose project `docker`
File: `/opt/fidscript-deploy/installer/docker/docker-compose.yml` (901 lines, compose v5.5.0 labels on every container). Evidence: `docker inspect <c> --format '{{index .Config.Labels "com.docker.compose.service"}}'` → all 11 below report `proj=docker`.

| # | Service → container | Image (digest, locally built?) | Ports (host→ctr) | Volumes / mounts | Health / notes |
|---|---|---|---|---|---|
| 1 | `docker-proxy` → `fidscript_docker_tcp` | `node:20-alpine` (`fb4cd12c`) | none | `/var/run/docker.sock:ro`, `./docker-version-proxy.js:ro` | Node proxy rewriting Docker API version (1.24→1.41) so Traefik's docker provider works; **the API holds the raw socket rw** (service 10) |
| 2 | `traefik` → `fidscript_traefik` | `traefik:v3.3` = v3.3.7 (`2cd5cc75`) | `80:80`, `443:443` | `traefik/traefik.yml:ro`, `traefik/dynamic:rw` (API writes here), `traefik/certs:ro`, `./secrets:ro`, volumes `fidscript_acme_dns`→`/acme-dns`, `fidscript_acme_http`→`/acme-http`; env `CLOUDFLARE_DNS_API_TOKEN_FILE=/run/secrets/cf_api_token` | healthy (ping). Multi-homed: networks fidscript-deployment/whatsapp/app/mail(`10.0.8.3`)/self-hosting/evolution/registry. Limit 0.2 CPU / 256MB. Prometheus metrics on :8080 |
| 3 | `postgres` → `fidscript_postgres` | `postgres:16-alpine` (PG **16.15**, `0cefaabd`) | none (internal 5432) | `fidscript_postgres:/var/lib/postgresql/data` (2.76GB) | healthy (`pg_isready`). Limit 1 CPU / 1GB. `POSTGRES_PASSWORD_FILE=/run/secrets/postgres_password` |
| 4 | `pgbouncer` → `fidscript_pgbouncer` | `pgbouncer/pgbouncer:1.15.0` (`aa8a38b7`, 6 y/o) | none (internal 6432) | `./pgbouncer.ini:ro`, secret `pgbouncer_userlist` | healthy (`nc -z localhost 6432`). Entrypoint resolves `postgres` IP at boot and seds it into a temp ini. **`env_file: ./secrets/api.env`** — pgbouncer therefore carries the *entire* API env in its own environment (all ~90 keys visible via `docker inspect`; see drift §3). Auth = **scram-sha-256** on /opt (repo file says `trust`, §3) |
| 5 | `redis` → `fidscript_redis` | `redis:7-alpine` (`858f009f`) | none (6379) | `fidscript_redis:/data` (25.96MB; AOF `--appendonly yes`; password via `/run/secrets/redis_password`) | healthy. Currently **1 key** (backup lock TTL). Limit 0.25 CPU/256MB |
| 6 | `nats` → `fidscript_nats` | `nats:2.10-alpine` (`b83efabe`) | none (4222/6222/8222) | `../config/nats-server.conf:ro`, `fidscript_nats:/data` (**1.196GB**, JetStream stream `$G`) | healthy (HTTP healthz) |
| 7 | `minio` → `fidscript_minio` | **`rustfs/rustfs:1.0.4`** (`ed9210d6`) — RustFS drop-in S3 replacing MinIO (MinIO images no longer publicly pullable; compose comment) | none (9000/9001 internal) | `fidscript_minio:/data` (995MB) | healthy (`/minio/health/live` — endpoint rustfs still answers). Keeps service name `minio` for `MINIO_ENDPOINT=minio:9000` |
| 8 | `stalwart` → `fidscript_stalwart` | `stalwartlabs/stalwart:v0.16.10` (`39fa0c8c`) | `25,143,587,465,993` published; `127.0.0.1:8090/8091→8080` | `../config/stalwart/config.json:ro` (bootstrap: RocksDB at `/var/lib/stalwart`), `fidscript_stalwart` (111.8MB), 2 secret files | healthy (`/dev/tcp` probe). Static IP `10.0.8.2` on fidscript-mail; recovery admin via `STALWART_RECOVERY_ADMIN` env |
| 9 | `acme-wildcard` → `fidscript_acme_wildcard` | `fidscript-acme-wildcard:latest` (`0f19c298`, **built 13 d ago from `./acme-wildcard/Dockerfile`** — lego-based) | none | `./acme-wildcard/loop.sh:ro`, `./acme-wildcard/state:rw` (`/certs`), `./traefik/certs/wildcard` (`/published`), `./secrets:ro` | **No healthcheck**. 6-hourly renew loop; issues `*.fidscript.com` via LE DNS-01 (CF token). `state/` holds the lego ACME account + `_.fidscript.com` keypair — must survive migration |
| 10 | `api` → `fidscript_api` | `fidscript-api:latest` (`15e9cacc`, **built 4 d ago from `/opt` checkout root**, `apps/api/Dockerfile`, 1.39GB) | `3001:3001` | `./secrets:ro` (bind, not docker-secrets — the node user can't read root-0400 files; compose comment), `/var/run/docker.sock` **rw**, `fidscript_functions:/data/functions`, `../scripts:ro`, `..:/opt/fidscript-deploy/installer:rw`, `../../applications:rw`, `./traefik:/etc/traefik:rw`; `group_add: ${DOCKER_GID}` | healthy (`/api/v1/health/live`). Runs the build queue (`MAX_CONCURRENT_BUILDS=2`, load ceiling 6, margin 256MB), deployment worker, backup scheduler, email-bootstrap. ~90 env keys (names in `secrets/api.env`, 81 keys) |
| 11 | `dashboard` → `fidscript_dashboard` | `fidscript-console:latest` (`755a768a`, **built 5 d ago; build context is `/home/ken/projects/apps/fidscript-deploy` — the /home repo, not /opt!**) | none (internal 3001) | none | healthy (node fetch probe). `NEXT_PUBLIC_API_URL` baked at build (`https://api.${DOMAIN}`) |

**Customer app containers** (created by the API deployment engine, *not* by any compose — no compose labels; `docker inspect` `Config.Env` shows per-project `DB_*`/`DATABASE_URL` pointing at `pgbouncer:6432/proj_<id>_<slug>`):

| Container | Image (tag = build id) | DB (verified via `DB_NAME`/`DATABASE_URL` env) | Health |
|---|---|---|---|
| `fidscript-next-mavens-5f18445f-28549f83` | `fidscript/next-mavens-5f18445f:mx7qsqf1-5jjd` | `proj_f2c4d8fd_next_mavens__default` | healthy |
| `fidscript-cerenity-scents-9177e055-565f8c4b` | `fidscript/cerenity-scents-9177e055:mxc276e5-pfbg` | `proj_2c80edee_cerenity_scents__def` | healthy |
| `fidscript-gmad-c1868e67-d11db71d` | `fidscript/gmad-c1868e67:mxi1cc19-8pql` | `proj_cdc7e6b7_gmad__default` | healthy |
| `fidscript-autoxmove-12e109b6-dd6f36c2` | `fidscript/autoxmove-12e109b6:mxrerpgk-1kog` | `proj_eadf461c_autoxmove__default` | healthy |
| `fidscript-soostori-e1f845c4-ba3ea526` | `fidscript/soostori-e1f845c4:mxvf0rnb-rhsk` | `proj_28e29ecb_soostori__default` | healthy |

All on network `fidscript-app` (`172.25.0.x`), restart `unless-stopped`, each carries project-specific env (per-project DB creds, plus third-party keys — Resend/Viventure/Cloudinary/Firebase/etc., **names only, values redacted**). `INSTANT_API/WS/DASH URIs` point at `*.fidscript.com` hosts served by stack B.

**`fidscript_registry`** (`registry:2`, `a3d8aaa6`, 3 y/o image) — created **2026-11-05** with `proj=docker, svc=registry` labels, but the `registry` service was **removed from the current compose** (grep of the 901-line file: no `registry:` service; the nested stale copy at `installer/docker/docker/docker-compose.yml` (Dec 14) also has none). It still runs: IP `172.24.0.6` (matches the `172.24.0.6:5000/…` image names in `docker images`), auth via bind of `secrets/app_runtime_registry_password_htpasswd.txt`, data volume `fidscript_registry_data`. §3: the API's `APP_RUNTIME_REGISTRY_URL` is **empty**, so the platform does not currently reference it.

### B. Instant data-plane stack — compose project `self-hosting`
File: `/home/ken/projects/core/instant/self-hosting/docker-compose.with-caddy.yml` (evidence: labels `proj=self-hosting` on 4 containers; networks `self-hosting_default`/`self-hosting_self-hosting_default` both exist). The **server image is an external-repo dependency**: `instant-server:fidscript` (`6ec9aaa6`, 7 wks old) built via `/home/ken/projects/core/instant/self-hosting/build-server.sh` (Clojure fork, HEAD `643d484e`).

| Service → container | Image | Ports | Volume / mounts | Health / notes |
|---|---|---|---|---|
| `postgres` → `self-hosting-postgres-1` | `ghcr.io/instantdb/postgresql:postgresql-17-pg-hint-plan` (`45916a14`) | none (5432) | `self-hosting_backend-db` (**439.3MB**, db `instant` only; `wal_level=logical`, pg_hint_plan) | created 2026-10-02; no healthcheck |
| `server` → `self-hosting-server-1` | `instant-server:fidscript` | `127.0.0.1:8888→8888` | `self-hosting_server_config` (717B, `/app/resources/config`) | recreated 2026-12-15; 2GB mem cap, `-Xmx1024m`. Env: `STORAGE_PROVIDER=cloudinary`, `S3_ENDPOINT=http://rustfs:9000` + `S3_APP_BACKUPS_BUCKET=app-backups`, `INSTANT_API_HOST=https://apiinstant.fidscript.com`, email via RESEND; STRIPE/POSTMARK/SENDGRID/GOOGLE-OAUTH keys present (names only) |
| `www` → `self-hosting-www-1` | `self-hosting-www:fidscript` (`7d277327`, **built 4 d ago from the instant repo**) | `127.0.0.1:3000→3000` | none | Instant dashboard |
| `maven-repository` → `self-hosting-maven-repository-1` | `caddy:2-alpine` (`5f5c8640`) | none (8081, routed by products.yml) | **bind of host file `/home/ken/projects/core/instant/self-hosting/Caddyfile.maven`**, `self-hosting_maven-repo` (917.6kB, `/srv/maven`) | no healthcheck |
| *(bare)* → `self-hosting-rustfs-1` | `rustfs/rustfs:latest` (`ed9210d6`) | none (9000/9001) | `self-hosting_minio_data` (120.5kB: buckets `instant-bucket`, `app-backups`) | **No compose labels** — created 2026-10-29 standalone with network alias `rustfs` on `self-hosting_default`. The rustfs service is declared in `docker-compose.yml`/`docker-compose.local.yml` (same dir), **not** in the running `with-caddy` file |
| `caddy` (declared in with-caddy) | caddy:2-alpine | — | — | **Not running** — no `self-hosting-caddy-1`, and its `caddy_data`/`caddy_config` volumes were never created. The main `fidscript_traefik` serves `instant.*`/`apiinstant.*`/`realtime.*`/`maven.*` hosts instead (products.yml) |

### C. Evolution/WhatsApp generation — compose project `next-mavens-evolution-api` (compose file GONE from host)
Evidence: containers carry labels `proj=next-mavens-evolution-api` but `find / -name 'docker-compose*.yml'` finds **no** compose file for that project anywhere on disk (repo `applications/whatsapp/docker-compose.addon.yml` is the *new* fidscript-whatsapp generation with different service names — it is not what is running).

| Container | Image (digest) | Ports | Volumes / mounts | Data observed |
|---|---|---|---|---|
| `platform-api` | `next-mavens-evolution-api-platform-api:latest` (`6b60a05f`, 3 wks, 2.02GB) | `127.0.0.1:8080→8080` | `next-mavens-evolution-api_platform_instances` (`/fidscript/instances`, 0B, 5 empty instance-id dirs), **RO bind `/home/whatsapp/backups`** (host dir is empty — created by docker) | Evolution API v2 ("Viventure"): env `PUBLIC_API_BASE=https://whatsapp.nextmavens.com/api/v1`, `AUTHENTICATION_API_KEY`, `PLATFORM_INTERNAL_API_KEY`, `PLATFORM_ENCRYPTION_KEY`, outbox/webhook tuning; healthy |
| `platform-postgres` | `postgres:15-alpine` (`f7d23353`) | none | `next-mavens-evolution-api_platform_postgres` (**173.6MB**) | DBs: `fidscript` + `fidscript_test`; Evolution tables: **4 instances, 1682 chats** (WhatsApp sessions/credentials) — customer data |
| `platform-redis` | `redis:7-alpine` (`858f009f`) | none | `next-mavens-evolution-api_platform_redis` (24.58MB) | `CACHE_REDIS_ENABLED=true` |
| `whatsapp-nextmavens` | `whatsapp-nextmavens:latest` (`1ef27100`, 3 wks, 1.37GB) | none (3000) | none | Next.js console; `API_INTERNAL_URL=http://platform-api:8080`, `NEXT_PUBLIC_API_URL=https://whatsapp.fidscript.com`; no healthcheck |

All four on network `next-mavens-evolution-api_platform-net` (`172.20.0.x`). **Still referenced by**: traefik `products.yml` routes (`whatsapp.fidscript.com`, `whatsapp.nextmavens.com`, `whatsappapi.fidscript.com` → `platform-api:8080` / `whatsapp-nextmavens:3000`); the main API's `EVOLUTION_API_KEY_FILE=/run/secrets/evolution_api_key`. **Not referenced by**: anything with the name `fidscript_whatsapp_api` (see §3.1).

### D. Registry generation — compose project `nextmavens-registry`
File: `/opt/nextmavens-registry/docker-compose.yml` (labels confirm `proj=nextmavens-registry`). Host dir `/opt/nextmavens-registry` = **1.1GB** (`storage/` 1005MB npm packages incl. scoped `@fidscript/*`, `conf/config.yaml` + 4 timestamped .bak copies, `plugins/`, `static/` 80kB, `certs/` 12kB, `scripts/backup.sh` → `/home/ken/backups/verdaccio` manual tarball, last one Oct 6, 20kB).

| Container | Image | Ports | Mounts | Health |
|---|---|---|---|---|
| `nextmavens-verdaccio` | `verdaccio/verdaccio:6.10.5` (`56074491`) | `127.0.0.1:4873→4873` | binds `conf|plugins|storage` under `/verdaccio/*` | healthy; serves `registry.fidscript.com` / `registry.nextmavens.com` (routed by products.yml), joined networks `nextmavens-registry_default` + `self-hosting_default` |
| `nextmavens-registry-static` | `caddy:2-alpine` | `127.0.0.1:4874→80` | `conf/static/Caddyfile:ro`, `static:ro` | healthy; serves `/-/static/*` UI extras + `registry.nextmavens.com/instant-mcp` static |

### E. Ad-hoc leftovers — three bare traefiks (generation "E")
All three: `traefik:v3.3`, created 2026-12-07 10:30–10:39, **restart policy `no`**, on the default bridge, no compose labels, no healthcheck — created via plain `docker run` during a config-validation session on Dec 7 (they mount `/tmp/tvalid.yml` / `/tmp/tls-stores.yml`, files that no longer exist).

| Container | Mounts | What it's doing |
|---|---|---|
| `tc` | `/opt/…/traefik/traefik.yml:ro`, `…/traefik/certs/wildcard:ro` | **Publishs host ports `180→80`, `1443→443`** (currently listening; `curl http://127.0.0.1:180` → 301 to a dead websecure). Docker provider is stuck error-looping: `Get "http://fidscript_docker_tcp:2375/…" no such host` (it sits on the default bridge, not the fidscript network) |
| `brave_joliot` | `…/traefik/dynamic:ro` + dangling `/tmp/tvalid.yml` | File-provider validation: erroring on `router uses nonexistent certificate resolver letsencrypt-dns` |
| `lucid_mclean` | dangling `/tmp/tls-stores.yml` + wildcard certs | Docker-provider error loop: `Cannot connect to the Docker daemon at http://localhost:2375` |

Nothing routes external traffic to them; no DNS evidence either way. They merely squat ports 180/1443 and spin error logs.

### F. Host-level (non-container) services
| Unit / process | Evidence | Serves |
|---|---|---|
| `fidscript-webmail.service` (active) | `systemctl cat`: Next.js `next start -p 3100` from **`/home/ken/projects/apps/fidscript-deploy/apps/webmail`** (the /home repo!), `EnvironmentFile=apps/webmail/.env.webmail` (holds `WEBMAIL_SSO_SECRET`, shared with API via `secrets/webmail_sso_secret`) | `webmail.fidscript.com` → `host.docker.internal:3100` (platform.yml) |
| `instant-mcp-http.service` (active) | node `/opt/fidscript-mcp-runner.mjs` (host-only file, **not in either repo root**; pins npm to `registry.nextmavens.com`, package `@fidscript/instant-mcp@0.6.10`) on `0.0.0.0:4876` | `instantmcp.fidscript.com`, `registry.nextmavens.com/instant-mcp` |
| `instant-mcp-monitor.timer` (active) | systemd timer | watches the MCP service |
| `instant-mcp-http-firewall.service` | `/etc/systemd/system/` | firewall rules for :4876 |
| crontab (user ken) | `crontab -l` | `5 6 * * *` `/home/ken/scripts/backup-instantdb.sh` (Instant DB dump → age-encrypt → B2 offsite, last success 2026-12-20, 7-day local retention in `/home/ken/data/backups`); `30 3 * * *` `/opt/fidscript-deploy/installer/scripts/docker-space-maintenance.sh` |

---

## 2. Compose-declared vs actually running (repo-declared ≠ live)

1. **`registry` service: declared nowhere now, container running.** `fidscript_registry` (created Nov 5, has `svc=registry` labels) has no service in `/opt` compose (nor in the Dec-14 nested copy). API env `APP_RUNTIME_REGISTRY_URL=` is empty → the platform isn't wired to it; it's a vestigial add-on.
2. **Observability (Prometheus/Loki/Grafana/Promtail/cAdvisor/postgres-exporter) is NOT in the main compose.** It exists only as the add-on `applications/observability/docker-compose.addon.yml` (container names `fidscript_prometheus/loki/grafana/promtail/cadvisor/postgres_exporter`, volumes `fidscript_prometheus_data`/`fidscript_grafana_data`/`fidscript_loki_data`, secret `observability_grafana_password`). **None of those containers run.** Yet: volumes still exist and hold **3.77GB + 14.6MB + 2.33GB** (`docker volume ls` → `LINKS 0` on all three); API env still sets `LOKI_INTERNAL_URL=http://fidscript_loki:3100`, `PROMETHEUS_INTERNAL_URL=http://fidscript_prometheus:9090`, `GRAFANA_URL=http://fidscript_grafana:3000` (+ `GRAFANA_ADMIN_PASSWORD_FILE` pointing at `secrets/observability_grafana_password` — note the main compose's `secrets:` block has **no** `observability_grafana_password` entry, only the .txt file on disk); dashboard sets the same two `*_INTERNAL_URL`s; `products.yml` still routes `prometheus.fidscript.com`/`grafana.fidscript.com`/`loki.fidscript.com` to nonexistent hosts. Per the compose comment, the API degrades log/metric reads to empty — no failure.
3. **Instant `caddy` service declared, not running** (by design here — traefik serves the hosts; its two volumes were never created).
4. **Instant `rustfs` runs without compose home** (`self-hosting-rustfs-1`, no labels, alias `rustfs`). `S3_ENDPOINT` in the running server env depends on it.
5. **`fidscript-instant` network** (external, declared by main compose) was created by project `fidscript-instant-test` and has **zero members**; the api reaches Instant via the `self-hosting` network instead (`INSTANT_API_HOST=http://self-hosting-server-1:8888`).
6. **Evolution generation has no compose on host** — the project labels prove it was `next-mavens-evolution-api`; no matching file remains (repo `applications/whatsapp/docker-compose.addon.yml` is a different, newer generation).
7. **Customer app containers have no compose home** — they are imperative `docker run`s of the deployment engine with labels-less env; rebuilding from repo alone would not recreate them (the API's deployments table + engine does).
8. **Services declared in main compose but with surprises**: `api` mount `..:/opt/fidscript-deploy/installer:rw` and `../../applications` — the API writes into the checkout's `installer/` tree at runtime (dynamic traefik files, scripts). `dashboard` build context points at `/home/ken/projects/apps/fidscript-deploy` (hardcoded absolute /home path in the /opt compose — a fresh VPS without that checkout cannot build the console).

## 3. Drift: `/opt` checkout vs `/home` repo

| Item | /opt (live) | /home (repo) |
|---|---|---|
| git HEAD | `5e38073` (commit dated 2026-11-27; **shallow** clone, boundary `c8e2fe8`), 8+ commits behind; working tree dirty (`git status` → many `M apps/api/…`) | `96adba4` (2026-12-14), also dirty |
| `docker-compose.yml` | 42,454 B, Dec 16 18:54; includes registry-less service set, `scram`-era comments | 42,355 B, Dec 16 12:41; **diff is comment-only** (537-541 lines reflowed SMTP comments) |
| `.env` | **22 live keys with values** (PLATFORM_DOMAIN=deploy.fidscript.com, PROJECT_SUBDOMAIN_ZONE, SERVER_IP, MINIO/POSTGRES/REDIS/SMTP creds, STALWART_JMAP_USER/PASSWORD, `INSTANT_API_HOST=http://self-hosting-server-1:8888`, `INSTANT_PUBLIC_API_HOST=https://apiinstant.fidscript.com`, `WEBMAIL_BASE_URL`, resource-guard tuning, `FUNCTIONS_SANDBOX_NETWORK=fidscript-functions`) + `.env.bak-20261214` (14 keys, pre-12-16 snapshot) | 490 B **template** (comments + `PROJECT_SUBDOMAIN_ZONE=fidscript.com` only) — repo intentionally holds no values |
| `secrets/` dir | exists on host only: 34 files (see inventory doc §6: 14 base names, `.txt` docker-secret pairs, `api.env`, htpasswd + pgbouncer SCRAM userlist, `cf_api_token`, `evolution_api_key`, `instant_superuser_token`, `webmail_sso_secret`, `stalwart_*`, `observability_grafana_password.txt`) | absent (bind-mounted, gitignored) |
| `pgbouncer.ini` | `auth_type = scram-sha-256` | `auth_type = trust` → **repo template does not match live auth mode**; a rebuild from repo would silently change pgbouncer auth |
| `scripts/` | `setup-wizard.sh` differs (27 diff lines, one of one differing file across the whole scripts tree) | canonical |
| stray copy | `installer/docker/docker/` — a **nested stale checkout** (Dec 14 compose 37.5KB, Dec 7 traefik/dynamic, acme-wildcard w/o state) | none |
| images | `fidscript-api:latest` built from /opt tree (4 d old); `fidscript-console:latest` built from **/home** tree | — |

## 4. Things that would surprise a rebuild-from-repo-alone

1. **`INSTANT_API_HOST` is set to a container-name address** (`http://self-hosting-server-1:8888`). A fresh self-hosting install names the service `server` → address breaks; the /opt `.env` override is load-bearing.
2. **`EVOLUTION_API_URL=http://fidscript_whatsapp_api:3099` does not resolve.** From inside `fidscript_api`: `getent hosts fidscript_whatsapp_api` → fails; `getent hosts platform-api` → `172.20.0.6`. The env name is a fossil of an earlier container naming; WhatsApp provisioning from the API would fail until pointed at `platform-api:8080`.
3. **`GITHUB_CLIENT_ID=REPLACE_WITH_YOUR_GITHUB_OAUTH_CLIENT_ID`** is still the placeholder in the live API env.
4. **The app-runtime registry holds no layers.** `fidscript_registry_data` = 3.8MB total: 6 repos (`autoxmove`, `autoxmove-12e109b6`, `fidscript-6d39d5fa`, `gmad-c1868e67`, `my-first-project`, `soostori-e1f845c4`) × 6 tiny blobs (837–1625 B each) = manifests/configs only. `docker pull 172.24.0.6:5000/…` would fail at layer fetch. All built images exist **only in the host daemon** (prune = history lost). The daemon also holds 11 older `autoxmove` build tags.
5. **Stale routes.** products.yml still points `prometheus/grafana/loki.fidscript.com` at dead hosts and `artifacts`/`files.fidscript.com` at a service (`artifacts`, `http://host.docker.internal:4876`-family static) — verify before migrating DNS.
6. **The three broken traefiks** squat host ports 180/1443 and hold dangling `/tmp` mounts; they'll vanish on reboot (restart=no) but until then they mask port conflicts.
7. **Disk headroom is gone**: 93% used (7.4G free on 96G). Build cache alone is 25.5GB; orphaned observability volumes 6.11GB. A rebuild-with-builds on a similar box needs the `docker-space-maintenance.sh` cron (03:30 daily) to be in place.
8. **External-repo dependencies of the "single platform"**: `instant-server:fidscript` + `self-hosting-www:fidscript` + `Caddyfile.maven` bind + the whole Instant `.env` live in `/home/ken/projects/core/instant` (separate Clojure fork, not the fidscript-deploy repo); webmail + maven caddy bind + webmail systemd run from the fidscript-deploy /home checkout; `/opt/fidscript-mcp-runner.mjs` is a host-only file in neither repo.
9. **`/opt/fidscript-deploy` is the runtime tree, not a clean checkout**: the API writes `traefik/dynamic/*.yml` and scripts into it (rw mounts), so git status is permanently dirty; a fresh-clone reinstall must re-create `.env`, `secrets/`, `acme-wildcard/state/`, `traefik/certs/wildcard/`, `config/` (nats conf, stalwart config.json) and the nested dirs by hand.
10. **`pgbouncer` carries the API's full env** via `env_file: ./secrets/api.env` — secret material is duplicated into the pgbouncer container's environment.

## 5. Health summary

`docker ps -a` (2026-12-21): all 31 Up. Healthy: api, dashboard, postgres, pgbouncer, redis, nats, minio (rustfs), stalwart, traefik, registry, verdaccio, registry-static, platform-api, platform-postgres, platform-redis + 5 customer apps (15). No healthcheck: docker_tcp, acme_wildcard, all self-hosting containers, evolution whatsapp-nextmavens, the 3 bare traefiks. Error-looping (functionally dead): `tc`, `brave_joliot`, `lucid_mclean`.
