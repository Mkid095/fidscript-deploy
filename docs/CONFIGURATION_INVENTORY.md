# FIDScript — Configuration Inventory

> Part of the packaging audit (2026-12-21). Every configuration surface in the
> installation, with its owner, and the "one source of truth per setting"
> violations found between them. All paths relative to the repo root unless
> stated. Verified by reading the files; nothing here was executed.

---

## 1. `installer/docker/.env` — the install's variable families

Generated (never committed — `.gitignore`: `installer/docker/.env`). Two
writers: the bootstrap `installer/scripts/install.sh` (IP-only, `PLATFORM_DOMAIN`
left empty) and `installer/scripts/setup-wizard.sh` (fills in the domain).
The committed worktree copy contains a single line:
`PROJECT_SUBDOMAIN_ZONE=fidscript.com` (line 8) — a deployment artifact.

### Variable families (as written by the installer, or read by the compose)

| Family | Variables | Set by | Read by |
|---|---|---|---|
| **Domain set** | `DOMAIN`, `PLATFORM_DOMAIN` (the wizard writes both to the same value), `PLATFORM_MAIL_HOST` (`mail.$DOMAIN`), `SERVER_IP` (auto-detected public IP), `PROJECT_SUBDOMAIN_ZONE` (the zone `{slug}.` project hosts publish on — deliberately separate from `PLATFORM_DOMAIN` so mail identity/CORS/dashboard host don't move when project zones do) | wizard `setup-wizard.sh:433-438`; bootstrap writes `DOMAIN=<IP>`, `PLATFORM_DOMAIN=` empty (`install.sh:341-366`) | api + dashboard compose env, traefik dynamic rules, the API's `PLATFORM_DOMAIN`/`PROJECT_SUBDOMAIN_ZONE` reads |
| **Identity** | `ADMIN_EMAIL`, `ADMIN_PASSWORD` | wizard | api seed (`ADMIN_EMAIL`/`ADMIN_PASSWORD` compose :433-434), ACME `email:` in regenerated static traefik.yml, `ACME_EMAIL` for the lego loop |
| **Secrets (values, mirrored into .env for compose interpolation)** | `POSTGRES_PASSWORD`, `REDIS_PASSWORD`, `MINIO_ACCESS_KEY`, `MINIO_SECRET_KEY` | both installers (values from `secrets/*.txt`) | compose interpolation (`${POSTGRES_PASSWORD}` etc.); also duplicated into `secrets/api.env` and `pgbouncer_userlist.txt` (§3, §6) |
| **Stalwart/mail** | `STALWART_VERSION` (image pin, default `v0.16.10`), `STALWART_RECOVERY_ADMIN` (`admin:<token>` bootstrap pair), `SMTP_SUBMISSION_USER`/`SMTP_SUBMISSION_PASS`, `PLATFORM_MAIL_HOST`, `SMTP_FROM` (default `noreply@fidscript.com`), `MINIO_EXTERNAL_ENDPOINT` | wizard/bootstrap | compose stalwart + api blocks |
| **Instant BaaS (public hostnames — "NOT generated, the operator's")** | `INSTANT_API_HOST`, `INSTANT_PUBLIC_API_HOST` (`https://apiinstant.$DOMAIN`), `INSTANT_DASH_HOST` (`https://instant.$DOMAIN`), `INSTANT_BACKEND_URL`, `INSTANT_DASHBOARD_URL`, `INSTANT_SUPERUSER_EMAIL` (= admin email), plus add-on secrets `INSTANT_POSTGRES_PASSWORD`, `INSTANT_MINIO_ACCESS_KEY`, `INSTANT_MINIO_SECRET_KEY` | wizard (`setup-wizard.sh:449-459`) + `addons.sh` secret generation | the `applications/instant` compose fragment; api env (compose :601-614) |
| **Add-on selection & secrets** | `FIDScript_ADDONS="id1,id2"`, per-addon `<ADDON>_<NAME>` secret values (e.g. `OBSERVABILITY_GRAFANA_PASSWORD`, `PACKAGE_MANAGER_REGISTRY_PASSWORD`, `WHATSAPP_POSTGRES_PASSWORD`), `OBSERVABILITY_CADVISOR_PORT`, `OBSERVABILITY_RETENTION`, `WHATSAPP_API_PORT`/`WHATSAPP_FRONTEND_PORT`, `WHATSAPP_STORAGE_ACCESS_KEY/SECRET_KEY`, `WHATSAPP_AUTHENTICATION_API_KEY`, `WHATSAPP_API_IMAGE`, `INSTANT_SERVER_IMAGE`, `INSTANT_CONSOLE_IMAGE`, `INSTANT_SERVER/CONSOLE/MAVEN_PORT`, `PACKAGE_MANAGER_REGISTRY_URL/STORAGE/PLUGINS`, `PACKAGE_MANAGER_MAVEN_PORT/STORAGE`, `FIDScript_COMPOSE_EXTRA` | `addons.sh select/apply` (records selection + writes secret values into .env so compose interpolation sees them, since `env_file:` doesn't feed interpolation — comment `addons.sh:209-212`) | add-on compose fragments |
| **Build/ops tuning** | `MAX_CONCURRENT_BUILDS` (default 2), `DEPLOY_RESOURCE_LOAD_CEILING`, `DEPLOY_RESOURCE_MARGIN_MB`, `BUILD_CPU_CAP` + `BUILD_MEM_CAP_MB` (the build governor's live BuildKit caps — defaults: half the host's cores / 4096 MB; `off`/0 disables), `SKIP_SEED`, `SIGNUP_INVITE_KEYWORD` | .env (bootstrap leaves most unset) | api compose :427-474 |
| **Registry short-cuts** | (no .env var — see §6) `REGISTRY_INTERNAL_URL` is hardcoded in compose, `REGISTRY_PUBLIC_HOST` is a compose-level `${REGISTRY_PUBLIC_HOST:-https://registry.fidscript.com}` default | compose | api + dashboard |

---

## 2. The secrets directory (`installer/docker/secrets/`)

Gitignored (`installer/docker/secrets/`); created `chmod 700`. Files and who
writes them:

**Core (bootstrap `install.sh:240-258` + wizard `setup-wizard.sh:362-423`):**
`postgres_password.txt`, `redis_password.txt`, `minio_access_key.txt`,
`minio_secret_key.txt`, `jwt_secret.txt`, `encryption_key.txt` (base64 of 32
random bytes — **not** hex; CryptoService rejects anything that isn't 32
decoded bytes), `stalwart_admin_token.txt`, `stalwart_webhook_secret.txt`,
`stalwart_credentials.txt` — **the two writers disagree on the format**:
`install.sh:310` writes `admin:<token>` (colon) while
`setup-wizard.sh:406` writes `admin <token>` (space). The Stalwart directory
file expects the space form; the API's recovery-pair extraction
(`api-entrypoint.sh:24-27`) splits on the last `:` — so which one a deployment
has in place changes what the API extracts. `system_mailbox_password.txt`,
`smtp_submission_user.txt` / `smtp_submission_pass.txt`, `fidscript_setup_token.txt`
(one-time, printed once in the summary), `webmail_sso_secret.txt`,
`cf_api_token.txt` (operator's Cloudflare token; empty file when skipped).
Every `X.txt` gets a sibling symlink `X` so the API's `*_FILE` convention
(`/run/secrets/jwt_secret`) and Docker's `secrets:` block (both without `.txt`)
resolve. Plus generated `api.env` and `pgbouncer_userlist.txt` (§3).

**Add-on (generated by `addons.sh generate_addon_secrets` on enable):**
`instant_postgres_password.txt` (chown uid 999), `instant_minio_access_key.txt`,
`instant_minio_secret_key.txt`, `whatsapp_postgres_password.txt` (uid 999),
`whatsapp_redis_password.txt`, `package_manager_registry_password.txt` (+
`_htpasswd.txt` with a bcrypt hash), `app_runtime_registry_password.txt` (+
`_htpasswd.txt`), `observability_grafana_password.txt` (chown uid 472),
`observability_prometheus_token.txt` (chown uid 65534).

**Rotation:** `rotate-jwt-secret.sh` writes `jwt_secret_prev` for the grace
window (compose `JWT_SECRET_PREV_FILE`, api :479).

**Consumption styles:**
- Docker `secrets:` mechanism — traefik, stalwart, postgres, redis, pgbouncer, the add-on registry/grafana (root-run containers read `/run/secrets/…`).
- Bind-mounted `./secrets:/run/secrets:ro` into the **api** — deliberately *not* Docker secrets, because the api runs as `node` (uid 1000) and a root-0400 secret file would be "Permission denied" (compose comment :628-633); the api entrypoint materializes every `*_FILE` env var by `cat`-ing the path (`api-entrypoint.sh:8-21`).

---

## 3. Per-service environment in the compose files

### Core (`installer/docker/docker-compose.yml`)

| Service | Notable env | Source of values |
|---|---|---|
| `traefik` | command-line flags (Prometheus metrics); `CLOUDFLARE_DNS_API_TOKEN_FILE=/run/secrets/cf_api_token` | secret file |
| `acme-wildcard` | `PLATFORM_DOMAIN` (default `deploy.fidscript.com`), `ACME_EMAIL` (default `admin@deploy.fidscript.com`), `CF_DNS_API_TOKEN_FILE` | .env + secret |
| `postgres` | `POSTGRES_DB/USER=fidscript`, `POSTGRES_PASSWORD_FILE` | secret |
| `pgbouncer` | `env_file: ./secrets/api.env`; entrypoint rewrites `pgbouncer.ini` (`host=postgres` → resolved IP, compose :135-150) | api.env + ini |
| `redis` | password from `redis_password.txt` (command reads `/run/secrets/`) | secret |
| `nats` | config mount `../config/nats-server.conf` (**file missing in this checkout** — `installer/config/` does not exist; on the live host it must, since compose binds it ro) | installer/config |
| `minio` | `RUSTFS_ACCESS_KEY/SECRET_KEY` from `${MINIO_*}` (.env), console enabled | .env |
| `stalwart` | `STALWART_RECOVERY_ADMIN` from .env; image pin `${STALWART_VERSION:-v0.16.10}`; config bootstrap `../config/stalwart/config.json` (**missing here**, `create_host_path: false`) | .env + installer/config |
| `api` | the largest surface (~45 vars in the compose block, :422-531): DB (`DATABASE_URL`/`DIRECT_URL` direct-postgres), `REDIS_URL`, `NATS_URL`, `MINIO_*`, `JWT_SECRET_FILE`/`ENCRYPTION_KEY_FILE`/`JWT_SECRET_PREV_FILE`, `CORS_ORIGIN`, `PLATFORM_DOMAIN`/`PLATFORM_PUBLIC_URL`/`PROJECT_SUBDOMAIN_ZONE`, `REGISTRY_INTERNAL_URL`/`REGISTRY_PUBLIC_HOST`/`REGISTRY_USERDB_FILE`/`REGISTRY_MANAGED_SCOPES`, `STALWART_JMAP_URL` (literal `http://10.0.8.2:8080/`), `STALWART_JMAP_USER/PASSWORD`, `STALWART_WEBHOOK_SECRET_FILE`, `WEBMAIL_SSO_SECRET_FILE`, `WEBMAIL_BASE_URL` (empty ⇒ `https://webmail.<PLATFORM_DOMAIN>`), `TRAEFIK_DYNAMIC_DIR=/etc/traefik/dynamic`, `INSTALL_SCRIPT_PATH`, `INSTALLER_DIR`/`APPLICATIONS_DIR` (host paths mounted into the image), `MAX_CONCURRENT_BUILDS` + resource guard, `APP_RUNTIME_REGISTRY_*`, `INSTANT_*` (server, public hosts, rotation grace, superuser token file, superuser email), `GRAFANA_*`, `EVOLUTION_API_URL`/`EVOLUTION_API_KEY_FILE`, `LOKI/PROMETHEUS_INTERNAL_URL`, `SKIP_SEED`, `SIGNUP_INVITE_KEYWORD`, `SERVER_IP`, `CLOUDFLARE_API_TOKEN_FILE` | .env + secrets + literals |
| `dashboard` | `NEXT_PUBLIC_API_URL` (build ARG `https://api.${DOMAIN}` **and** runtime env), `NEXT_PUBLIC_PLATFORM_DOMAIN`, `API_INTERNAL_URL`, `REGISTRY_INTERNAL_URL`, `LOKI/PROMETHEUS_INTERNAL_URL`, `NODE_OPTIONS` (ipv4first DNS) | .env + literals |

### Add-ons (fragments merged by `addons.sh`)

- **instant**: `${INSTANT_POSTGRES_PASSWORD}`, `${INSTANT_MINIO_*}` (.env), image
  pins `${INSTANT_SERVER_IMAGE:-ghcr.io/instantdb/server:latest}`,
  `${INSTANT_CONSOLE_IMAGE:-ghcr.io/instantdb/dashboard:latest}`; the console's
  public URLs (`INSTANT_API_URI` etc.) come from the project `.env`
  ("they are public hostnames and only the operator knows them" — comment
  :203-205); `S3_ENDPOINT` internal (`http://instant-storage:9000`); port
  overrides `INSTANT_SERVER/CONSOLE/MAVEN_PORT`.
- **whatsapp**: `${WHATSAPP_POSTGRES_PASSWORD}`, `${WHATSAPP_REDIS_PASSWORD}`,
  `${WHATSAPP_AUTHENTICATION_API_KEY:-change-me}`, `${WHATSAPP_STORAGE_*:-minioadmin}`;
  management layer reads `env_file: ../../applications/whatsapp/whatsapp-api.env`
  (gitignored; template `whatsapp-api.env.example` — **which contains a concrete
  48-hex `AUTHENTICATION_API_KEY` and a business Gmail; flagged LEAK in the
  2026-12-02 audit, still present**).
- **package-manager**: `${PACKAGE_MANAGER_REGISTRY_URL:-http://localhost:4873}`
  (the public URL Verdaccio advertises — must be the public one), volume
  overrides `PACKAGE_MANAGER_REGISTRY_STORAGE/PLUGINS`, `${PACKAGE_MANAGER_MAVEN_*}`;
  config `applications/package-manager/verdaccio/config.yaml` (uplinks to npmjs,
  `@fidscript-deploy/*` local-only) + the two static token pages.
- **app-runtime**: `registry:2` env (htpasswd auth, delete enabled); htpasswd
  file from `addons.sh`.
- **observability**: `${OBSERVABILITY_RETENTION:-30d}`,
  `${OBSERVABILITY_CADVISOR_PORT:-8082}`; Grafana env includes the
  **hardcoded** `GF_SECURITY_ADMIN_USER: kennedygithinjioffice@gmail.com`
  (:166) with the password from the uid-472-owned secret file; Prometheus
  scrape token via `/etc/prometheus/scrape_token`; configs:
  `prometheus/prometheus.yml`, `loki/loki-config.yml`,
  `promtail/promtail-config.yml`, `grafana/provisioning/` + `dashboards/`.
- **email**: identical merge of the core stalwart block (no-op on the shipped
  layout).

---

## 4. The Traefik configuration layers

| File | Owner | Contents / notes |
|---|---|---|
| `traefik/traefik.yml` (static) | wizard rewrites it (`setup-wizard.sh:749-825`); bootstrap leaves the committed one | Entry points, ping, ACME resolvers (`letsencrypt-dns` Cloudflare DNS-01 / `letsencrypt-http`), file provider (dynamic dir, watch), Docker provider via `fidscript_docker_tcp:2375`. **Committed version has `email: admin@fidscript.com` in both resolvers (:53, :63) — a fidscript.com identity on every host that doesn't run the wizard.** |
| `traefik/dynamic/platform.yml` | wizard generates it from a `__DOMAIN__`/`__CERT_RESOLVER__` template (`setup-wizard.sh:587-719`); bootstrap generates an IP-only variant (`install.sh:413-471`) | Console/dashboard apex + wildcard `{slug}.{DOMAIN}` catch-all + `/api` path router + product host routers (storage., jmap., stalwart-admin., webmail., metrics., install.sh). The **committed file in the repo is the published fidscript.com output** (fidscript.com literals throughout, :32-195) — "Managed by FIDScript Platform — do not edit manually". |
| `traefik/dynamic/products.yml` | copied from `installer/config/traefik/products.yml` (a path that **does not exist in this checkout**) when present; the committed file is the fidscript.com snapshot | Routers + upstreams for the older-generation product containers (`self-hosting-*`, `platform-api`, `whatsapp-nextmavens`, `nextmavens-verdaccio`/`-static`), the observability hosts, and the npm registry/token/reset pages (see SERVICE_DEPENDENCY_MAP §4). |
| `traefik/dynamic/dynamic-deployments.yml` | **written at runtime by the API** (`deployment-routes.service.ts`, via `TRAEFIK_DYNAMIC_DIR=/etc/traefik/dynamic` — the same directory the compose mounts rw into traefik) | Custom-domain routers + legacy `{slug}.apps.{domain}` 308 redirects; "sections left out rather than written empty" (Traefik v3 rejects empty maps). |
| `traefik/certs/wildcard/` | written by `fidscript_acme_wildcard` (atomic rename) | fullchain+privkey for the websecure defaultCertificate. |

---

## 5. External `.env` files (outside this repo)

| File | Role |
|---|---|
| `/home/ken/projects/core/instant/self-hosting/.env` | The **live Instant data plane's** env (`docker-compose.with-caddy.yml` reads it via `env_file: .env`): public URLs (`INSTANT_API_URI=https://apiinstant.fidscript.com`, `INSTANT_BACKEND_URL`, `INSTANT_DASHBOARD_URL=https://instant.fidscript.com`), Caddy domains, postgres (user/pass/db, pool 20), `INSTANT_SERVER_IMAGE=instant-server:fidscript`, superuser email, Google OAuth client id/secret, Resend API key, Cloudinary account (`f65o17cm`) + keys, `S3_ENDPOINT=http://rustfs:9000`, `INSTANT_SELF_HOSTED=true`, canonical `INSTANT_MAVEN_HOST=https://instant.fidscript.com/maven`, `INSTANT_MCP_URL=https://registry.nextmavens.com/instant-mcp`. **This is a populated production file: it contains live secrets (postgres password, Resend key, Cloudinary keys, Google OAuth secret) and fidscript.com identities.** Its `.env.example` sibling documents the template. |
| `apps/webmail/.env.webmail` (live host, untracked; `.env.example` tracked) | Standalone webmail: `STALWART_URL`, admin user/pass, `WEBMAIL_ADMIN_*`, `WEBMAIL_BASE_URL`, `DATABASE_URL` (SQLite). The tracked `.env.example` carries a real Stalwart admin pair (LEAK, redacted). |
| `applications/whatsapp/whatsapp-api.env` (live host, gitignored; `.example` tracked) | Management-layer env (`PORT=3099`, DB/Redis DSNs, `AUTHENTICATION_API_KEY`). |
| `installer/ops/backup/telegram.env` (live host, mode 600, gitignored; `telegram.env.example` tracked) | Telegram offsite backup credentials: `TELEGRAM_BOT_TOKEN` (posts to the private backup channel only) + `TELEGRAM_BACKUP_CHAT_ID`. The token never reaches logs, manifests, or channel messages; the hourly offsite timer arms only when it is present. |

**The Instant fork's canonical-domain layer** (`client/lib/domain-config.ts` in
that repo): every Instant package (MCP, dashboard, CLI, Android docs) reads
`INSTANT_API_HOST`/`INSTANT_DASH_HOST`/`INSTANT_MAVEN_HOST` from env at build/
runtime, defaulting to the fidscript.com values. That file is the declared
single source of truth inside the fork — the *deployment-side* truth is the
fork's `.env` above.

---

## 6. Prisma migrations — schema config-of-record

- `apps/api/prisma/migrations/` — **52 migrations** (from
  `20260618000000_init` to `20261216020000_build_env_pool`) +
  `migration_lock.toml` (postgresql). The API image copies the whole
  `apps/api/prisma/` dir (Dockerfile layer 3) and the entrypoint runs
  `prisma migrate deploy` on **`DIRECT_URL` (direct postgres, not pgbouncer —
  pgbouncer's transaction mode breaks Prisma's prepared statements)** on every
  start, with failed-migration auto-resolution; seed runs after (idempotent).
- Stalwart v0.16's "database-keyed config" (listeners, hostname, directory,
  DKIM) lives in its RocksDB data store and is managed through JMAP — i.e. the
  mail server's config-of-record is its *data store*, not a file.
- Webmail uses its own `prisma/schema.prisma` + SQLite (`data/webmail.db`).
- The Instant fork's schema is Instant's own (pg17 + `pg_hint_plan`).

---

## 7. "One source of truth per setting" violations

The same value set in two or more places, with the places that agree and the
places that don't.

### 7.1 The platform domain (3+ places)

The domain string lives in:
1. `installer/docker/.env` (`DOMAIN`/`PLATFORM_DOMAIN`) — the writer the wizard
   owns;
2. `traefik/dynamic/platform.yml` (router rules) — **generated** from the .env
   value, but the *committed* file carries fidscript.com literals;
3. `traefik/dynamic/products.yml` — committed fidscript.com/nextmavens.com
   literals;
4. `traefik/traefik.yml` static (ACME `email:`) — committed fidscript.com;
5. the api's compose env (`PLATFORM_DOMAIN`, `PLATFORM_PUBLIC_URL`,
   `CORS_ORIGIN`, `PROJECT_SUBDOMAIN_ZONE`, `MINIO_EXTERNAL_ENDPOINT`,
   `INSTANT_PUBLIC_API_HOST`, `INSTANT_DASH_HOST`, `PLATFORM_MAIL_HOST`) — all
   `${VAR:-deploy.fidscript.com}`-style defaults;
6. **API code defaults** (`config.get('PLATFORM_DOMAIN', …)`) — and the 2026-12-02
   audit found **three different defaults for the same variable in the same
   codebase**: `deploy.fidscript.com` (~15 sites), `fidscript.com` (~5),
   `apps.local` (~8). Unset env ⇒ per-code-path random behavior;
7. CLI `DEFAULT_API_URL=https://fidscript.com` (env-overridable) and console
   snippet fallbacks `https://fidscript.com` ×3 (baked at build).

**Verdict:** .env → generated traefik files is a clean single-writer chain;
the violations are (a) the committed literal snapshots, (b) the divergent code
defaults, (c) `PROJECT_SUBDOMAIN_ZONE` intentionally decoupled (documented, OK).

### 7.2 Stalwart address (2 places, one not env-driven)

- `STALWART_JMAP_URL`/`STALWART_SMTP_HOST` are **literals** in the compose
  (`http://10.0.8.2:8080/`, `10.0.8.2`, :524, :534) — no `${}` interpolation, so
  `.env` cannot move them; a host that changes the `fidscript-mail` subnet
  breaks JMAP silently. The `10.0.8.x` pins (stalwart .2, traefik .3, api .10)
  are internal-consistent but deployment-specific.
- `PLATFORM_MAIL_HOST` (`mail.$DOMAIN`) is env-driven in .env but the code
  default is `mail.deploy.fidscript.com` (`mailbox-crud.service.ts:149`).

### 7.3 Postgres password (4 copies)

`secrets/postgres_password.txt` → mirrored into `.env`
(`POSTGRES_PASSWORD`) → `secrets/api.env` (`POSTGRES_PASSWORD`) →
`secrets/pgbouncer_userlist.txt` (uid-70 file) → the api's
`DATABASE_URL`/`DIRECT_URL` compose literals (`postgresql://fidscript:${POSTGRES_PASSWORD}@postgres:5432/fidscript`). The 2026-12-13 observation log records a real incident from this duplication ("pgbouncer SCRAM — userlist verifier re-synced from pg_shadow"). Rotation = touching four files by hand.

### 7.4 Registry identity (5 places, two generations)

- `REGISTRY_INTERNAL_URL` — **hardcoded** `http://nextmavens-verdaccio:4873`
  in two compose blocks (api :498, dashboard :774): not a setting at all, a
  literal pointing at the older-generation container.
- `REGISTRY_PUBLIC_HOST` — env with default `https://registry.fidscript.com`
  (:505).
- `.npmrc` + `publishConfig.registry` ×5 packages + CLI
  `DEFAULT_REGISTRY_URL` — all `registry.fidscript.com` (publish-time, fine for
  the official build; a customer's registry must be pointed at via
  `FIDScript_REGISTRY_URL`/`REGISTRY_PUBLIC_HOST`).
- `node-buildpack.provider.ts:400-405` — generated `.npmrc` for customer
  builds: `NPM_REGISTRY_URL` env → `PLATFORM_REGISTRY_URL` env → literal
  `https://registry.fidscript.com` fallback.
- The token-page static HTML and `products.yml` route the registry under
  `registry.fidscript.com` *and* `registry.nextmavens.com`.

### 7.5 SMTP submission credentials (3 copies)

`SMTP_SUBMISSION_USER/PASS` in `.env` **and** `secrets/api.env` **and**
`secrets/smtp_submission_{user,pass}.txt` (the wizard writes both the .env
lines *and* the txt files from the same `STALWART_ADMIN_TOKEN`).

### 7.6 Instant URLs (3 copies, two repos)

`INSTANT_API_HOST`/`INSTANT_PUBLIC_API_HOST`/`INSTANT_DASH_HOST` in the
platform `.env` (wizard-written), mirrored into the api compose (:601-603),
**and** the fork's `self-hosting/.env` (`INSTANT_API_URI`, `INSTANT_API_HOST`,
`INSTANT_DASH_HOST` — "the single source of truth" per the fork's own comment,
:67-70). Changing the public Instant host means editing two repos' env files.

### 7.7 Observability (1 hardcoded identity)

`GF_SECURITY_ADMIN_USER` is a literal personal Gmail in the add-on compose
(:166) — the only observability setting that is *not* env/secret-driven.

### 7.8 WhatsApp (2 generations)

`EVOLUTION_API_URL`: image-baked default `http://fidscript_whatsapp_api:8080`
(corrected by compose to `:3099`), code fallback `http://platform-api:8080`
(legacy container). The frontend `frontend.conf` hardcodes `Origin
https://whatsapp.fidscript.com` on ~10 proxy locations — not env-driven at all
(nginx has no templating here).

### 7.9 The deleted `installer/config/` (one source that no longer exists)

`installer/config/{services.tsv, nats-server.conf, stalwart/config.json,
traefik/products.yml}` were removed in the big refactor but are still
referenced by: nats compose mount, stalwart compose mount, `dns.sh`
(SERVICES_FILE), the wizard's products.yml copy step, and the
application-services reader. Effect: those settings have **no** source of
truth in a fresh checkout — the live host's copies are the only ones.

---

## 8. Inventory of every config file (by owner)

| Owner | Files |
|---|---|
| Bootstrap/wizard | `installer/docker/.env`, `secrets/*` (generated), `traefik/traefik.yml` (rewritten), `traefik/dynamic/platform.yml` (generated), `/etc/cron.d/fidscript-space` or user crontab |
| Traefik | static `traefik.yml`, dynamic `platform.yml`/`products.yml`/`dynamic-deployments.yml`, `certs/wildcard/` (lego), ACME state volumes |
| API container | everything in its compose env block; mounted `installer/` + `applications/` trees; the traefik dynamic dir; secrets dir |
| pgbouncer | `pgbouncer.ini` (dynamic host rewrite), userlist secret |
| nats | `installer/config/nats-server.conf` (missing here) |
| stalwart | `installer/config/stalwart/config.json` (missing here) + RocksDB data store (JMAP-managed) |
| Add-ons | each fragment + its configs: `observability/{prometheus,loki,promtail,grafana}/*`, `package-manager/{verdaccio/config.yaml, maven/Caddyfile, static/*.html}`, `whatsapp/{frontend.conf, whatsapp-api.env(.example), validate-stack.sh}`, `instant/maven/Caddyfile` |
| Instant fork | `self-hosting/.env` (+ `.env.example`, `Dockerfile.*`, `Caddyfile*`, `build-server.sh`) |
| Schema | `apps/api/prisma/{schema.prisma, migrations/, seed.ts}`, `apps/webmail/prisma/` |
| Host process | `apps/webmail/.env.webmail` (live host) |
