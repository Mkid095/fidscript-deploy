# FIDScript — External Dependencies

> Part of the packaging audit (2026-12-21). Everything that lives **outside**
> the installation: code repositories, container images, third-party SaaS and
> network services. "Mandatory / optional" calls are verified against the
> installer scripts and the API source; secret values found in tracked or
> on-disk files are flagged, never reproduced.

---

## 1. Code repositories (GitHub)

| Repo | Role | How it is reached |
|---|---|---|
| `github.com/Mkid095/fidscript-deploy` | The platform itself. The bootstrap clones it: `REPO_URL="${FIDSCRIPT_REPO:-https://github.com/Mkid095/fidscript-deploy.git}"` (`installer/scripts/install.sh:27`) — env-overridable, so a forked install is a one-variable change. Also the `repository.url` of all five published packages (`git+https://github.com/Mkid095/fidscript-deploy.git`) | git clone at install time; `git pull` on re-run |
| `github.com/Mkid095/instant` | The InstantDB **Clojure fork** — the project data plane. Local checkout `/home/ken/projects/core/instant`. Its `self-hosting/build-server.sh` builds `instant-server:fidscript` (default tag `localhost:5000/instant-server:custom`), consumed by the live host's `self-hosting` compose (`INSTANT_SERVER_IMAGE=instant-server:fidscript` in that `.env`). The fork's CI uploads Kotlin/Android SDK artifacts into the served Maven volume. Declared as the "source" of the Instant application in `applications/README.md`. | separate repo, same machine; image pulled/built locally |
| `github.com/go-acme/lego` releases | The acme-wildcard image downloads lego `v4.23.0` at **image build time** (`acme-wildcard/Dockerfile:9-13`, `ARG LEGO_VERSION=v4.23.0`, linux-amd64 tarball). A host that cannot reach GitHub at build time cannot build the wildcard-cert issuer. | curl at docker build |
| `stalwartlabs/stalwart`, `verdaccio/verdaccio` | Upstream projects run from images only ("the platform wraps them and never changes them" — `applications/README.md`). | Docker pulls |
| Customer repositories | The deployment engine clones whatever the operator's projects point at (`git` is in the API image for exactly this, plus `unzip` for uploads). GitHub **webhooks** (`/api/v1/webhooks/github`) trigger builds; GitHub **OAuth apps** (`GITHUB_CLIENT_ID/SECRET` in `secrets/api.env`, placeholder by default; callback `https://api.${DOMAIN}/api/v1/users/me/github/callback`) power the app-auth `user-github` module. | GitHub API/HTTP |

## 2. Container images (what to pin)

Pinned in the compose files today (verified strings):

| Image | Pin | Used by |
|---|---|---|
| `traefik` | `traefik:v3.3` | core |
| `node` (proxy) | `node:20-alpine` | `fidscript_docker_tcp` |
| `postgres` | `postgres:16-alpine` (core), `postgres:15-alpine` (whatsapp) | core / whatsapp add-on |
| `pgbouncer/pgbouncer` | `1.15.0` | core |
| `redis` | `redis:7-alpine` | core + whatsapp |
| `nats` | `nats:2.10-alpine` | core |
| `rustfs/rustfs` | `1.0.4` | core storage, instant storage, whatsapp storage (replaced the unpullable `minio/*` images — compose comment :229-240) |
| `stalwartlabs/stalwart` | `${STALWART_VERSION:-v0.16.10}` (env-pinned; bootstrap writes `STALWART_VERSION=v0.16.10`) | core mail |
| `fidscript-acme-wildcard` | built locally from `./acme-wildcard` (debian:bookworm-slim + lego v4.23.0) | core |
| `fidscript-api`, `fidscript-console` | built from the monorepo (node:20-bookworm-slim bases; pnpm 9.0.0 via corepack; `prisma@5.22.0`, `tsx@4.21.0` installed at build time; the API image apt-installs docker-cli/buildx/compose-plugin, `git`, `unzip`, `postgresql-client-16` (PGDG repo), `apache2-utils` (htpasswd) from `download.docker.com` + `apt.postgresql.org` at build time) | core |
| `registry:2` | untagged `registry:2` | app-runtime add-on |
| `evoapicloud/evolution-api` | **`:latest`** | whatsapp add-on (the least pinned of the stack) |
| `nginx` | `nginx:alpine` | whatsapp frontend |
| `verdaccio/verdaccio` | `6.10.5` | package-manager |
| `caddy` | `caddy:2-alpine` | maven repos (package-manager + instant) |
| `alpine` | `3.19` | verdaccio init seeder |
| `prom/prometheus` | `v2.53.0` | observability |
| `grafana/grafana` | `11.4.0` | observability |
| `grafana/loki`, `grafana/promtail` | `3.1.1` | observability |
| `gcr.io/cadvisor/cadvisor` | `v0.51.0` | observability |
| `prometheuscommunity/postgres-exporter` | **`:latest`** | observability |
| `ghcr.io/instantdb/postgresql` | `postgresql-17-pg-hint-plan` | instant add-on |
| `ghcr.io/instantdb/server` | `${INSTANT_SERVER_IMAGE:-ghcr.io/instantdb/server:latest}` | instant add-on (live host uses the locally built `instant-server:fidscript`) |
| `ghcr.io/instantdb/dashboard` | `${INSTANT_CONSOLE_IMAGE:-ghcr.io/instantdb/dashboard:latest}` | instant add-on (live host builds `self-hosting-www:fidscript`) |
| `amazon/aws-cli` | **`:latest`** | instant bucket init (one-shot) |
| `fidscript-whatsapp-api` | operator-built `fidscript-whatsapp-api:latest` | whatsapp `management` profile |

`apt.postgresql.org` and `download.docker.com` are also external at API image
build time (PGDG + Docker repos in the Dockerfile).

## 3. Cloudflare — mandatory or optional?

**Answer: optional to *install*, effectively mandatory to *use*.**

- **Optional at bootstrap (verified):** `setup-wizard.sh:147` — "Paste the API
  token (Enter to skip Cloudflare)"; skipping prints the manual DNS record list
  (from `installer/config/services.tsv`) and selects the HTTP-01 resolver
  (`CERT_RESOLVER=letsencrypt-http`, :572-576). The bootstrap `install.sh`
  writes an IP-only Traefik config and leaves `cf_api_token.txt` empty.
- **But without a Cloudflare token, three features are dead (verified):**
  1. **Wildcard project certificates.** `acme-wildcard/loop.sh:19-21,48` — the
     lego loop only runs when the CF token file is non-empty; otherwise it
     sleeps every 6 hours forever, and every `{slug}.{PLATFORM_DOMAIN}` first-
     level host answers with Traefik's self-signed default certificate.
     LegO's provider is hardcoded to `--dns cloudflare` (loop.sh:51, 55) and
     Traefik's `letsencrypt-dns` resolver is `dnsChallenge.provider: cloudflare`
     — **no other DNS provider is wired up** (a different provider would need
     code/config changes, not an env var).
  2. **Automatic DNS for customer domains.** The `domains` module publishes
     A/TXT/MX/SPF/DKIM/DMARC records through the Cloudflare API
     (`cloudflare-zone.service.ts` walks up labels to the zone; per-project
     OAuth apps exist as an alternative — but both are Cloudflare).
  3. **Mail auto-integration DNS** (DKIM/SPF/DMARC/MX on project domains) —
     same provider.
- What Cloudflare provides that has **no in-repo alternative**: DNS record
  automation, DNS-01 ACME (wildcard certs), the installer's zone discovery
  (`cf_find_zone` walks `domain → parent → …`).

## 4. Let's Encrypt

- Both ACME resolvers point at `https://acme-v02.api.letsencrypt.org/directory`
  (committed `traefik.yml:60,67` and the wizard's template :801, :808).
- The lego wildcard loop (`fidscript_acme_wildcard`) issues/renews
  `*.{PLATFORM_DOMAIN}` + the apex with a 60-day margin, state bind-mounted at
  `acme-wildcard/state/` (so a rebuild doesn't re-register and trip LE rate
  limits).
- Stalwart's per-domain TLS (`stalwart-domain-tls.service.ts:36-48`) provisions
  Stalwart's own ACME provider (DNS-01, LE directory) — the mail server issues
  its own certs for customer domains through Stalwart, again needing the DNS-01
  path.

## 5. IP detection

`api.ipify.org` with fallbacks `api.my-ip.io/v2/ip.txt` and `ifconfig.me/ip`
(`install.sh:105-108`, wizard :58-59). Failure degrades to "IP-less install"
(warning only, `install.sh:117-120`) — the platform still boots; only the DNS
record targets and `SERVER_IP` come out empty.

## 6. The Instant fork & its Maven repo

- **Repo**: `github.com/Mkid095/instant` (local `/home/ken/projects/core/instant`).
  The live data plane is its `self-hosting/docker-compose.with-caddy.yml`
  project. Its services are `postgres`, `www`, `server`, `caddy`,
  `maven-repository` → containers `self-hosting-postgres-1`,
  `self-hosting-www-1`, `self-hosting-server-1`, `self-hosting-maven-repository-1`
  (compose project name = directory name) — and the platform's `products.yml`
  routes exactly those names. It reads its own `.env` (see
  CONFIGURATION_INVENTORY §5). Server image `instant-server:fidscript` is
  built by `self-hosting/build-server.sh` from `server/Dockerfile.self-hosted`;
  the www image `self-hosting-www:fidscript` comes from `Dockerfile.www`
  (build-arg `INSTANT_API_URI` baked in).
- **Maven repo**: the Kotlin/Android SDK is served from a volume that the fork's
  CI uploads artifacts into; both the repo add-on's `fidscript_instant_maven`
  and the live `self-hosting-maven-repository-1` are thin caddy
  `file_server`s over that volume with a CORS `*` header (Gradle requirement).
  The fork's `client/lib/domain-config.ts` is the canonical domain source for
  the MCP/Android/CLI snippets it renders.
- **External SaaS the fork's live `.env` uses** (verified in that file, values
  redacted): **Cloudinary** (storage provider, account `f65o17cm` + API key +
  secret), **Resend** (magic-code/invite email, `re_…` key; `EMAIL_FROM=
  noreply@fidscript.com`), **Google OAuth** (console sign-in, real client
  id/secret committed in the .env). The template (`.env.example`) offers
  `STORAGE_PROVIDER=minio` (the bundled RustFS) as the self-contained
  alternative — so all three are **optional by design, live in production**.
  Stripe/Postmark/SendGrid/SMTP env exist but are empty.
- **Gemini**: the API's `ai` module is disabled unless `GEMINI_API_KEY[_FILE]`
  is set (`gemini.provider.ts:32`) — optional.

## 7. npm registry / package publishing

- **Publish target**: `https://registry.fidscript.com` — the platform's own
  Verdaccio. `.npmrc` maps `@fidscript-deploy:registry=` to it; five packages
  carry `publishConfig.registry` (cli, mcp-server, sdk, events, types); the
  token is expected in `~/.npmrc` or CI `NPM_TOKEN` (the repo `.npmrc`
  deliberately holds no token).
- **Public npm uplink**: Verdaccio proxies everything it doesn't hold to
  `https://registry.npmjs.org/` (`applications/package-manager/verdaccio/
  config.yaml` uplinks) — so **customer app builds that `npm install` public
  packages need internet egress to npmjs.org**. `@fidscript-deploy/*` is
  `local-only` (never proxied — a published platform package can't be shadowed
  by npmjs).
- **Maven**: Gradle/Kotlin consumers of the Instant SDK reach the platform's
  Maven host (`INSTANT_MAVEN_HOST`, default `https://instant.fidscript.com/maven`).
- No CI publishing pipeline exists in the repo (`.github/workflows/` is empty,
  `.github/deploy-keys/` empty — deleted in the 2026-11 refactor).

## 8. Hardcoded fidscript.com / nextmavens.com / fixed-IP references

The consolidated, current list (full classification in the scan below; this is
the "where it lives" index):

| Surface | Location |
|---|---|
| Traefik dynamic routers (product hosts: instant./apiinstant./realtime./cliinstant./instantmcp./maven./whatsapp./whatsappapi./prometheus./grafana./loki./registry./files. + nextmavens aliases) | `installer/docker/traefik/dynamic/products.yml` (literals; "do not edit manually" header) |
| Traefik dynamic platform routers (apex, wildcard catch-all, api., storage., s3., jmap., stalwart-admin., webmail.) | `installer/docker/traefik/dynamic/platform.yml` (committed fidscript.com snapshot) |
| ACME e-mail `admin@fidscript.com` | committed `traefik/traefik.yml:53,63` |
| DANE contact `mailto:admin@fidscript.com` in DKIM TLS records | `apps/api/src/modules/email/stalwart/stalwart-domain-tls.service.ts:60` |
| Legacy 308 redirect builder `{slug}.deploy.fidscript.com` | `apps/api/src/modules/domains/services/platform-hostnames.service.ts:70` (intentional, no env — second-generation hosts are retired) |
| `REGISTRY_INTERNAL_URL=http://nextmavens-verdaccio:4873` | `installer/docker/docker-compose.yml:498,774` (api + dashboard) |
| External networks `self-hosting_…`, `next-mavens-evolution-api_platform-net`, `nextmavens-registry_default` | `docker-compose.yml:843-851`, created by `install.sh:484` / `setup-wizard.sh:734` |
| `Origin https://whatsapp.fidscript.com` (~10 proxy locations) | `applications/whatsapp/frontend.conf` |
| `whatsapp.fidscript.com` URLs baked into the committed static assets (`sitemap.xml` locs; `frontend.dist/` is served by nginx) | `applications/whatsapp/frontend.dist/` — wrong sitemap/branding for any other domain |
| System-mail logo hotlink `https://webmail.fidscript.com/_next/image?url=%2Flogo.png…` | `apps/api/src/common/brand-logo.ts:13` (used by every system-mail template) — every customer's transactional mail references *our* webmail host for the logo; env-overridable only by code change |
| Grafana admin user (personal Gmail) | `applications/observability/docker-compose.addon.yml:166` |
| Stalwart static IPs `10.0.8.2` / `.3` / `.10` + subnet `10.0.8.0/24` | `docker-compose.yml:83,331,705,825` + `STALWART_JMAP_URL`/`STALWART_SMTP_HOST` literals (:524, :534) |
| Live VPS IP `72.61.89.110` | test fixtures + docs (`domain-health.dns-records.spec.ts`, `email-blocklist-sweep.service.ts:200` comment, `docs/webmail/*`, `docs/product/UX_AUDIT.md`) |
| `github.com/Mkid095` | `install.sh:27` (env-overridable), 5× `package.json` repository.url, `applications/README.md` |
| Committed credential material | `applications/whatsapp/whatsapp-api.env.example:118,159` (48-hex key + Gmail), `apps/webmail/.env.example` (real Stalwart admin pair), `docs/HANDOVER.md`, and the **untracked-but-on-disk** `apps/webmail/.env.webmail` + `/home/ken/projects/core/instant/self-hosting/.env` (live secrets: postgres password, Resend key, Cloudinary keys, Google OAuth secret). Flagged as LEAK in the 2026-12-02 audit — **still present in the worktree.** |

---

# Domain-independence scan

## Method

Whole-repo greps (excluded: `node_modules/`, `.next/`, `dist/`, `docs/`,
`.git`, lockfiles): `fidscript.com`, `api.fidscript.com`,
`registry.fidscript.com`, `mail./imap./smtp.` fidscript hosts, `nextmavens`,
`apiinstant.fidscript.com`, `10.0.8.x`, `github.com/Mkid095`, and
`https://fidscript.com/install.sh` (zero hits — the install script is served at
`/install.sh` of the *platform* domain by the API, `INSTALL_SCRIPT_PATH` →
`installer/scripts/install.sh`; the `https://fidscript.com/install.sh` form is
the fidscript.com deployment's own URL, not a reference inside the code).

**Classes:** `OFFICIAL-DEFAULT` = fine, overridable by env/config;
`PROD-DEP` = fidscript.com/nextmavens-only production wiring, should be
env-driven; `CUST-OK` = must be env-driven for a customer install — **verified
it is**; `ACCIDENTAL` = hardcoding that breaks portability.

## Findings, classified

### CUST-OK — verified env-driven (the dynamic references, with their env var)

| Setting | Env var / mechanism | Verified at |
|---|---|---|
| Platform domain / apex | `DOMAIN`, `PLATFORM_DOMAIN` | `setup-wizard.sh:433-438` writes .env; compose interpolates; wizard regenerates `platform.yml` from the `__DOMAIN__` template (:587-719) |
| Project subdomain zone | `PROJECT_SUBDOMAIN_ZONE` | compose :494 → api `platform-hostnames.service.ts:46` (`config.get('PROJECT_SUBDOMAIN_ZONE', 'fidscript.com')` — official default) |
| Public registry host (what `fidscript login` writes into `~/.npmrc`) | `REGISTRY_PUBLIC_HOST` (default `https://registry.fidscript.com`) | compose :505 — the comment documents exactly why it's its own setting |
| Webmail SSO base | `WEBMAIL_BASE_URL` (empty ⇒ `https://webmail.<PLATFORM_DOMAIN>`) | compose :556; `webmail-sso.service.ts:72-83` |
| JMAP user/pass | `STALWART_JMAP_USER`, `STALWART_JMAP_PASSWORD` | compose :531-532; entrypoint extracts the hash from `STALWART_RECOVERY_ADMIN` (`api-entrypoint.sh:24-27`) |
| Instant public hosts | `INSTANT_API_HOST`, `INSTANT_PUBLIC_API_HOST`, `INSTANT_DASH_HOST`, `INSTANT_API_URI` (fork) | compose :601-603; wizard :449-459; fork `.env`/`.env.example` |
| Mail host / sender | `PLATFORM_MAIL_HOST`, `SMTP_FROM` | compose :536, :542 (defaults fidscript.com — official) |
| Object-store public endpoint | `MINIO_EXTERNAL_ENDPOINT` | compose :472 (wizard sets `https://storage.$DOMAIN`) |
| Observability host | `GRAFANA_URL` | compose :620 |
| WhatsApp Evolution endpoint | `EVOLUTION_API_URL` | compose :451 override |
| Image registry | `APP_RUNTIME_REGISTRY_URL/USERNAME` | compose :585-586 |
| CLI registry/API | `FIDScript_REGISTRY_URL` (default `https://registry.fidscript.com`), `FIDScript_API_URL` | `apps/cli/src/commands/registry-auth.ts:33-36`, `url.ts` resolver chain (saved credential → env → default) |
| MCP endpoint | `FIDSCRIPT_API_URL` (default `http://localhost:3001`) | `apps/mcp-server/src/index.ts:47` |
| Instant fork domains | `INSTANT_API_HOST/DASH_HOST/MAVEN_HOST` env with fidscript.com defaults | fork `client/lib/domain-config.ts` (the fork's declared single source of truth) |
| Dashboard build | `NEXT_PUBLIC_API_URL` build-arg + runtime env | compose :749-763 |

### OFFICIAL-DEFAULT — fidscript.com values that are legitimate defaults

- Compose `${PLATFORM_DOMAIN:-deploy.fidscript.com}` fallbacks (acme-wildcard
  :381-382, minio endpoint :472, CORS :486, PLATFORM_PUBLIC_URL :495,
  INSTANT public hosts :602-603).
- `loop.sh` defaults (`PLATFORM_DOMAIN:-fidscript.com`, `ACME_EMAIL:-
  admin@fidscript.com`).
- API code defaults `config.get('PLATFORM_DOMAIN', 'deploy.fidscript.com' |
  'fidscript.com')` — numerous; official default, but **inconsistent across
  files** (3 default values for one variable — CONFIGURATION_INVENTORY §7.1).
- `install.sh` `REPO_URL` default `github.com/Mkid095/fidscript-deploy`
  (env-overridable `FIDSCRIPT_REPO`).
- `publishConfig.registry` ×5 + `.npmrc` + CLI guide text — publish-time
  official default.
- Console doc snippets `npx --registry=https://registry.fidscript.com …`
  (`apps/console/src/content/docs/*`) — marketing/docs content, acceptable on
  the official platform.

### PROD-DEP — production-only wiring that a foreign install will carry unless edited

| Item | Location | Why it's production-only |
|---|---|---|
| `REGISTRY_INTERNAL_URL=http://nextmavens-verdaccio:4873` (api + dashboard) | compose :498, :774 | Literal older-generation container name; a fresh host with the new add-on must override it (no env var exists — **should be env-driven**) |
| `EVOLUTION_API_URL` fallback `http://platform-api:8080` | `whatsapp.service.ts:66` | Legacy container |
| Committed `platform.yml` / `products.yml` (fidscript.com + nextmavens.com literals, `self-hosting-*`/`platform-api`/`nextmavens-*` upstreams) | `traefik/dynamic/` | Published-output snapshots; the wizard regenerates `platform.yml` only; `products.yml` is copied from `installer/config/traefik/products.yml`, which is **absent** in this checkout |
| Committed static `traefik.yml` ACME e-mail `admin@fidscript.com` | `traefik/traefik.yml:53,63` | Wizard rewrites with `$ADMIN_EMAIL`; bootstrap doesn't |
| Stalwart IP pins `10.0.8.2/.3/.10` + `STALWART_JMAP_URL`/`STALWART_SMTP_HOST` literals | compose :83,:331,:524,:534,:705,:825 | Works for any host **only because the compose defines the same `10.0.8.0/24` subnet**; not movable by .env |
| `Origin https://whatsapp.fidscript.com` ×~10 | `applications/whatsapp/frontend.conf` | nginx conf has no templating; wrong Origin for any other domain (SaaS proxying) |
| `whatsapp.fidscript.com` sitemaps/branding in the served static assets | `applications/whatsapp/frontend.dist/` | committed build output, same host assumption |
| System-mail logo URL `webmail.fidscript.com/_next/image/…` | `apps/api/src/common/brand-logo.ts:13` | "one place" for the brand, but a customer's mail hotlinks our webmail host |
| `GF_SECURITY_ADMIN_USER` personal Gmail | observability compose :166 | Identity, not env |
| DANE contact `admin@fidscript.com` | `stalwart-domain-tls.service.ts:60` | Baked into DKIM TLS records |
| Fork `self-hosting/.env` (apiinstant./instant. fidscript.com, live secrets) | `/home/ken/projects/core/instant/self-hosting/.env` | The live data plane's config; a customer install must write their own |
| App catalogue aliases `whatsapp-nextmavens`, `nextmavens-verdaccio` | `application-runtime.service.ts:15-16` | Intentional dual-generation awareness (verified comment), acceptable |

### ACCIDENTAL — hardcoding that is a portability bug

| Item | Location | Note |
|---|---|---|
| Webmail theme-sharing cookie `domain=.fidscript.com` | `apps/webmail/src/components/theme-toggle.tsx:34`, `mailbox/topbar.tsx:139` | A cookie on any other domain gets the wrong `Domain=` attribute; should derive from the host |
| Console baked constants: `REGISTRY_URL = 'https://registry.fidscript.com'` | `apps/console/src/app/(project)/projects/[projectId]/cli/page.tsx:15` | Snippet generator, not the CLI's behavior (CLI is env-driven) |
| Console API fallbacks `https://fidscript.com` | `cli/page.tsx:37`, `connect/page.tsx:44`, `integrations/page.tsx:57` (and `login/page.tsx:19` brand text) | Baked at build; `host ? https://host : 'https://fidscript.com'` |
| `node-buildpack.provider.ts:400-405` fallback `https://registry.fidscript.com` for generated customer `.npmrc` | API | Env-overridable (`PLATFORM_REGISTRY_URL`), so half-accidental |
| `SIGNUP_INVITE_KEYWORD` comment "set to 'nextmavens'" | compose :435 | Cosmetic |
| `PLATFORM_DOMAIN` default divergence (`deploy.fidscript.com` / `fidscript.com` / `apps.local`) | ~28 API sites (2026-12-02 audit §D1; `apps.local` fallbacks in `dns-engine.service.ts:107`, `domain-wizard.service.ts:108`) | Unset-env behavior is code-path-dependent |
| Bootstrap defect (pre-existing, F-series from 2026-12-02 audit still open in this tree): dashboard build `context: /home/ken/projects/apps/fidscript-deploy` (compose :748); `install.sh:516` `${INSTALLER_DIR}` undefined under `set -u`; `installer/config/` deleted but still mounted (nats :211, stalwart :315) | — | A fresh-clone install fails or silently misbehaves on these three; verified still present in the current files |

## Verdict — can a VPS owner point everything at their own domain with only .env edits?

**Mostly yes for the core platform; no for the product add-on hosts and a few
baked strings.** The chain that works with `.env` alone (after running the
wizard once, or editing `.env` + re-running the writer):

- `DOMAIN`/`PLATFORM_DOMAIN` → regenerated `platform.yml` + api/dashboard env →
  apex, wildcard project hosts, `api.`, `storage.`, `s3.`, `jmap.`,
  `stalwart-admin.`, `webmail.`, metrics — all correct.
- `PROJECT_SUBDOMAIN_ZONE`, `MINIO_EXTERNAL_ENDPOINT`, `PLATFORM_MAIL_HOST`,
  `SMTP_FROM`, `INSTANT_*` public hosts, `REGISTRY_PUBLIC_HOST`,
  `WEBMAIL_BASE_URL`, `GRAFANA_URL` — all env-driven and verified.

**Files that still need hand-editing on a foreign domain (the list):**

1. `installer/docker/traefik/dynamic/products.yml` — fidscript.com/nextmavens.
   literals + legacy upstreams. The wizard only copies it from the missing
   `installer/config/traefik/products.yml`, so on a fresh install the operator
   must author it (or delete it and lose the product hosts). *(PROD-DEP)*
2. `installer/docker/traefik/traefik.yml` (static) — ACME e-mail only if the
   bootstrap path is used (the wizard rewrites it). *(cosmetic)*
3. `installer/docker/docker-compose.yml` — `REGISTRY_INTERNAL_URL`
   (:498, :774) if running the new package-manager add-on instead of
   `nextmavens-verdaccio`; `EVOLUTION_API_URL` shape if the WhatsApp add-on
   replaces the legacy `platform-api`. *(literals, no env var)*
4. `applications/whatsapp/frontend.conf` — ~10 `Origin
   https://whatsapp.fidscript.com` lines; plus the `whatsapp.fidscript.com`
   URLs baked into the served `frontend.dist/` assets (sitemap etc.).
   *(ACCIDENTAL/PROD-DEP)*
5. `applications/observability/docker-compose.addon.yml:166` — the Grafana
   admin user. *(ACCIDENTAL)*
6. `apps/webmail` sources — `.fidscript.com` cookie domain
   (`theme-toggle.tsx`, `topbar.tsx`); requires a rebuild. *(ACCIDENTAL)*
7. `apps/api/src/common/brand-logo.ts:13` — system-mail logo hotlink to
   `webmail.fidscript.com`; requires a code change (or env) per deployment.
   *(ACCIDENTAL)*
8. The console bundle's registry/API snippet constants (`cli/page.tsx` etc.) —
   baked at build; cosmetic (the CLI/MCP tools themselves are env-driven).
9. `/home/ken/projects/core/instant/self-hosting/.env` (the other repo) — the
   live data plane's public URLs/identity; a fresh install using the
   add-on's `applications/instant/` instead would use `INSTANT_SERVER_IMAGE`
   + the platform .env, and this file becomes irrelevant.
10. (Optional hygiene) DANE contact in `stalwart-domain-tls.service.ts:60`,
    `PLATFORM_DOMAIN` default unification across the API.

**Bottom line:** the *core platform* is genuinely domain-independent behind
`.env` (with the committed literal files understood as deployment snapshots the
wizard rewrites). The **product-host layer (`products.yml`), the two compose
literals, the WhatsApp nginx conf + `frontend.dist/` assets, the webmail
cookie, the Grafana identity, and the system-mail logo hotlink** are the
residual hand-editing surface — seven files, all small.
