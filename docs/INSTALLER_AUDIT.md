# FIDScript Installer, Update & Backup Audit (Phase 1)

**Date:** 2026-12-21 · **Scope:** read-only audit of the installer, update, and backup machinery
**Source of truth:** `/home/ken/projects/apps/fidscript-deploy` (working tree, commit `96adba4` on `main`, plus uncommitted local edits — see §0.1)
**Live production:** `/opt/fidscript-deploy` (shallow clone at commit `5e38073`, 2026-11-27 — ~3 weeks behind the source tree; inspected read-only only)

Method: all statements below are traced to `file:line` in the source tree or to observed
production state (`docker ps`/`inspect`, `git`, filesystem, GitHub API). **No destructive
actions were performed.** A clean-VPS install was *not* executed; "fresh-clone" failure
analyses in §7 are static (git-tracked-vs-required-file comparison), flagged as such.

---

## 0.1 Two subtleties that frame everything else

1. **The local tree is ahead of git HEAD and of the public GitHub repo.**
   `git status` shows **264 modified tracked files + 171 untracked files** on top of HEAD
   (`git rev-parse` confirms local HEAD == `origin/main` == `96adba4`, i.e. the public
   `main` branch is at that commit, 2026-12-14). The working tree therefore contains ~3
   weeks of uncommitted work (file mtimes Dec 15–21). This audit traced the **working
   tree**; a fresh VPS running the advertised one-liner gets the **public committed state
   (`96adba4`)**, which is an *older* version of the same files. Every "fresh clone"
   blocker in §7 (F1–F3) was re-verified against the public repo (GitHub API / raw URLs at
   `main` = `96adba4`), not just the local working tree, so it holds for what a VPS would
   actually fetch.
2. **Production was not built by this installer.** `/opt/fidscript` and
   `/usr/local/bin/fidscript*` do not exist on the production host, and the production
   checkout is a shallow clone at a Nov-27 commit with its own local edits and
   hand-maintained `installer/config/` + `installer/addons/` directories (root-owned,
   Nov 30). So "works in production" and "works via the installer" are different claims, and
   this audit can only confirm the former.

---

## 1. Execution-path trace: `curl … | bash` → working console

### 1.1 What the advertised one-liner actually serves

The advertised command is `curl -sSL https://fidscript.com/install.sh | bash`.

- **It is NOT a copy baked into an image.** The API serves it from a host-file mount:
  `apps/api/src/main.ts:99-113` registers `GET /install.sh` that streams
  `INSTALL_SCRIPT_PATH` if that file exists. In the compose file the api service mounts
  `../scripts/install.sh` → `/opt/fidscript-install/install.sh`
  (`installer/docker/docker-compose.yml:668`, env `INSTALL_SCRIPT_PATH: /opt/fidscript-install/install.sh`
  at `:561`). Verified in the live api container mounts:
  `/opt/fidscript-deploy/installer/scripts/install.sh -> /opt/fidscript-install/install.sh`.
- **So the script served is the repo's `installer/scripts/install.sh`** ("Dumb Bootstrap
  Installer v2.1.0"). It is the *non-interactive* bootstrap, not the interactive wizard.
- **Failure mode:** `main.ts:107` is `if (existsSync(INSTALL_SH))` — if the mount is missing
  the route silently does not exist; `curl` gets a 404 with no guidance.
- **A fresh VPS can get the script from the public GitHub repo instead** — the repo is public
  and `installer/scripts/install.sh` exists on `main` (verified: raw URL returns 200 with the
  v2.1.0 header). The bootstrap's own default clone URL is that public repo:
  `REPO_URL="${FIDSCRIPT_REPO:-https://github.com/Mkid095/fidscript-deploy.git}"`
  (`install.sh:27`). So the bootstrap does **not** depend on fidscript.com at all; it
  depends on the public GitHub repo being up.

### 1.2 Step-by-step: `install.sh` (the bootstrap)

Traced from `installer/scripts/install.sh` (working tree; public `main` copy is a subset of
this — 4 lines fewer). All 14 numbered steps:

| # | What it does | Evidence / notes |
|---|---|---|
| 1 | Requires root | `:67-71` |
| 2 | OS detect; only Ubuntu/Debian "supported", others **warn and continue** | `:75-100` |
| 3 | Auto-detect public IP via ipify / my-ip / ifconfig.me (8s timeouts) | `:104-120`; **no prompt** — a wrong IP is silently used |
| 4 | `apt-get` install of Docker CE + compose plugin from download.docker.com; adds users to docker group | `:125-175`; no version pin on Docker itself |
| 5 | **Clone `git clone -b main --depth 1`** of the public repo to `/opt/fidscript-deploy`; if present, `git fetch/checkout/pull main` and **warn-and-continue on pull failure** | `:184-195` — **no pinned ref/sha**; `SCRIPT_BRANCH` defaults to `main` (`:37`) |
| 6 | Symlink `/opt/fidscript → /opt/fidscript-deploy/installer` (repo checkout *is* the install dir) | `:200-211` |
| 7 | Symlink `/usr/local/bin/fidscript` → `installer/scripts/install.sh` + convenience links for `setup-wizard/health-check/configure-firewall/addons` | `:216-231` |
| 8 | Generate 13 secrets into `installer/docker/secrets/` (chmod 600/700): postgres, redis, minio×2, jwt, stalwart admin+webhook, webmail_sso, system_mailbox, smtp_submission, `cf_api_token` (empty), **`fidscript_setup_token`** | `:240-322`. Volume-trap guard: refuses to regenerate creds when a named volume exists but its secret file doesn't (`:266-281`) |
| 9 | Write `.env` + `api.env` + pgbouncer userlist. **`ADMIN_PASSWORD=${ENCRYPTION_KEY}`** — the admin seed password *is* the base64 AES-256 key | `:341-400` (`:348`). `SMTP_FROM` defaults to `noreply@fidscript.com` (`:356`) |
| 10 | Write a **minimal IP-fallback-only** Traefik `dynamic/platform.yml` (single `ip-fallback` router to the dashboard on `:3001`, no domain routers, no TLS) | `:402-486` |
| 11 | `docker compose up -d --build` from `installer/docker` (build context = repo root) | `:492-507`. Failure is fatal (good), but the log is truncated to `tail -20` (`:503`) |
| 12 | Wait for core services (postgres, pgbouncer, redis, nats, minio, api, dashboard), 5-min cap each, "healthy or just running" | `:526-575`; `is_service_healthy` falls back to *running* if no health status (`:533-541`) |
| 13 | One-shot `docker compose run api npx prisma migrate deploy` — **graceful failure** (`\|\| true`) | `:577-590` |
| 14 | Print `http://<IP>:3001`, `…/setup`, and "open the setup page" | `:592-619` |

**Optional add-ons step (between 11 and 12):** if `.env` contains `FIDScript_ADDONS=`, it
runs `${INSTALLER_DIR}/scripts/addons.sh apply` — **`INSTALLER_DIR` is never defined anywhere
in install.sh** (`grep` confirms the single occurrence at `:516` has no assignment). Under
`set -Eeuo pipefail` this is an unbound-variable abort. It only fires on a *re-run* of the
bootstrap after add-ons were selected (fresh runs have no `FIDScript_ADDONS` line), so first
installs survive it; a re-run dies mid-step-11 with a shell error.

### 1.3 What "first healthy boot" requires (and where it breaks on a fresh clone)

The compose core stack is: `docker-proxy, traefik, postgres, pgbouncer, redis, nats, minio
(rustfs), stalwart, acme-wildcard, api, dashboard`
(`docker-compose.yml` service list, `:1-801`). For the first healthy boot, *all* of these
must start, which in turn requires files that a **git clone does not contain** (verified
against `git ls-files` and the public GitHub tree):

| Required file | Tracked in git / public repo? | Evidence |
|---|---|---|
| `installer/docker/acme-wildcard/{Dockerfile,loop.sh}` (compose `build.context: ./acme-wildcard`, `:373-375`) | **NO** — untracked locally (`git status` `??`), 404 on public raw | `docker compose up -d --build` **cannot build `fidscript-acme-wildcard`** on a fresh clone |
| dashboard build context = absolute `/home/ken/projects/apps/fidscript-deploy` (`:748` working / `:704` committed + public) | **NO such path on a VPS** | `docker build` context missing → **build fails** on a fresh VPS |
| `installer/config/nats-server.conf` (nats mount `../config/nats-server.conf`, `:211`) | **NO** (no `installer/config/` in git or public repo; exists only in prod, hand-made) | nats container starts with an auto-created *directory* in place of the conf → crash/healthcheck-fail |
| `installer/config/stalwart/config.json` (stalwart bind, `create_host_path: false`, `:314-319`) | **NO** (prod-only hand-made file) | `create_host_path:false` makes Compose **fail hard** when the file is absent |
| `installer/config/services.tsv` (wizard DNS + summary, `dns.sh:14`) | **NO** (nowhere on disk, repo or prod) | wizard DNS-creation and link-summary print nothing (silent) |
| `installer/addons/<id>/` (wizard add-on discovery, `setup-wizard.sh:205`) | **NO** in git/public (prod-only; the git-tracked add-on home is `applications/`) | wizard step 5 always reports "No add-ons are available in this install" on a fresh clone |

**Conclusion (static analysis, not executed):** as the public `main` branch stands, a fresh
VPS `curl … | bash` run reaches step 11 and **`docker compose up -d --build` fails** — at
minimum on `acme-wildcard` (missing build context) and `dashboard` (missing absolute
context), and on `stalwart`/`nats` (missing config files). The bootstrap then exits 1
(`install.sh:504-506`). The installer *could not* have produced a working platform from the
current public repo without manually supplying those files. This is the single most important
finding of the audit (see §7, F1–F3).

### 1.4 The browser `/setup` flow (where control passes from shell to web)

After the bootstrap prints the IP URL, the operator opens `http://<IP>:3001/setup`:

- **Page:** `apps/console/src/app/(setup)/setup/page.tsx` → `SetupWizard`
  (`apps/console/src/components/setup/setup-wizard.tsx`). Server-side it calls
  `discover()`, `installationStatus()`, `applications()`
  (`apps/console/src/lib/api/installation.ts`).
- **API:** `InstallationController` (`installation.controller.ts`) exposes
  `GET /installation/discover|status|validate`, `POST /installation/configure`
  (guarded by `SetupTokenGuard`), `GET /installation/operations/:id/stream` (SSE progress),
  `PATCH /installation/cloudflare-oauth`.
- **The one-time setup token** gates `configure`: `setup-token.guard.ts` compares the
  `x-setup-token` header against the file `SETUP_TOKEN_FILE`
  (default `/run/secrets/fidscript_setup_token.txt`), which is the `fidscript_setup_token`
  secret the bootstrap generated and printed. Once lifecycle = `CONFIGURED` the routes are
  permanently closed (`:48`).
- **Step pipeline** (`installation-steps.ts`, order fixed by
  `INSTALLATION_STEPS = ['dns','proxy','certificate','email','health']` in
  `installation.error.ts:1`):
  1. **dns** — `DnsStep.validate` requires a Cloudflare zone for the domain; `execute`
     creates a `deploy` subdomain record. (Cloudflare-centric; manual-DNS mode is not
     exercisable here.)
  2. **proxy** — `ProxyStep` → `TraefikProxyProvider.configurePlatformRouting` writes
     `/etc/traefik/dynamic/platform.yml` (in-container path = the bind-mounted host
     `traefik/dynamic`), via `buildPlatformRoutes` (`platform-routes.ts`). `reload()` is a
     **no-op** — it relies on Traefik's file-provider `watch:true` (`:42-50`).
  3. **certificate** — `CertificateStep` is effectively a no-op; actual issuance happens
     in the `letsencrypt-dns/http` resolvers and the `acme-wildcard` lego loop.
  4. **email** — `EmailStep` just records `adminEmail` (Stalwart is assumed up).
  5. **health** — `HealthStep` is a no-op success.
- **`InstallationOrchestratorService`** (`installation.service.ts`): Redis-locked,
  two-phase-atomic (DB transaction → external I/O → completion transaction), creates the
  admin user idempotently, stores CF OAuth creds encrypted with the platform
  `ENCRYPTION_KEY`, and flips lifecycle to `CONFIGURED`. On failure it marks the operation
  `FAILED` and lifecycle `FAILED`.

### 1.5 The *shell* wizard (`setup-wizard.sh`) — a parallel, separate path

`setup-wizard.sh` is an **independent** interactive path (symlinked as
`fidscript-setup-wizard` by the bootstrap). It does **not** call the API; it writes the
same artifacts by hand:

- 7 `read -r` prompts: domain, admin email, admin password (min 12, shown as dots),
  Cloudflare token (skippable), add-on numbers, review.
- **Does not start the stack** — it ends by printing
  `cd <docker> && sudo docker compose up -d --build` (`:864-865`).
- Generates the same secret set as the bootstrap (idempotent: keeps existing files,
  `:327-423`), writes its own full `.env` (`:433-459` — *different* shape from the
  bootstrap's `.env`), rewrites the Traefik static `traefik.yml` and dynamic `platform.yml`
  with real routers (`:587-720`), creates external docker networks, schedules the daily
  space-maintenance cron, and prints the one-time setup token.
- **Add-on discovery is broken on a fresh clone:** `ADDONS_ROOT` points at
  `installer/addons` (`:205`), which is not in git (the tracked home is `applications/`), so
  step 5 finds nothing. (The API-side reader *does* fall back to `applications/` —
  `application-manifest.reader.ts:35-39` — the shell wizard does not.)
- **DNS + summary depend on `installer/config/services.tsv`** (`dns.sh:14`), which does not
  exist anywhere, so `create_dns_records` and `print_summary` iterate over a missing file
  and print nothing (silent no-op, `:543-559`, `:871`).

### 1.6 What `addons.sh` enables

`fidscript-addons list|select|enable|disable|status|apply` (`addons.sh`). Selection state
lives in `.env` as `FIDScript_ADDONS="a,b"`. `enable` validates (requires/conflicts/host
ports), generates per-addon secrets (`<slug>_<name>.txt`, optional bcrypt htpasswd), writes
`<ADDON>_<NAME>` into `.env`, and `docker compose`-merges
`docker-compose.addon.yml` for each enabled addon. The `--no-recreate` flag exists because
the platform may be installing an app *from inside a container it would otherwise
recreate* (`:331-342`). Production evidence that this path works: the live host has
observability/instant/whatsapp/registry/app-runtime add-ons up (see §2 table and §4).

### 1.7 Manual / undocumented steps an operator must still do

1. **Registrar nameserver change to Cloudflare** — the wizard prints the nameservers and a
   "do this at your registrar" note but cannot do it (`setup-wizard.sh:524-535`). DNS will
   not resolve until the operator does it.
2. **`docker compose up -d --build`** after the shell wizard (the wizard does not run it).
3. **`configure-firewall.sh`** is never called by any other script — ports 22/80/443/25/465/587/143/993
   must be opened by hand or by running `fidscript-configure-firewall` (Stalwart publishes
   those ports; publishing alone is not enough — `docker-compose.yml:281-297`).
4. **GitHub OAuth credentials** in `api.env` are placeholders
   (`GITHUB_CLIENT_ID=REPLACE_WITH_…`, `install.sh:383-384`); GitHub login won't work until
   the operator fills real values.
5. The **one-time setup token** is printed once (wizard `:876-883` or bootstrap step 8); if
   the operator loses it, the `/setup` routes are permanently closed unless they re-read it
   from `secrets/fidscript_setup_token.txt`.

---

## 2. State table (each status backed by evidence)

| Mechanism | STATUS | Evidence |
|---|---|---|
| **Bootstrap installer** (`install.sh`) | **partial** | Script is complete and self-consistent, but on the current public repo it cannot complete step 11 on a fresh VPS (missing `acme-wildcard` ctx, `/home/ken` dashboard ctx, `installer/config/*` — §1.3, F1–F3). Untested on a clean VPS. |
| **Shell wizard** (`setup-wizard.sh`) | **partial** | Config/secret writing is solid and idempotent; but add-on step is dead on a fresh clone (`installer/addons` not in git), DNS + summary are no-ops (`services.tsv` absent), and it never starts the stack. |
| **Browser `/setup` flow** | **partial** (wired end-to-end, not executed) | `installation.*` module is fully wired, guarded, and Redis-locked (§1.4). Requires a running api + valid setup token; **not exercised end-to-end in this audit** (would be mutating). |
| **Add-ons** (`addons.sh`) | **works-as-claimed** | Live host runs 5 add-ons (observability, instant, whatsapp, registry, app-runtime); volumes + addon secrets + bcrypt htpasswd all present in prod (`docker volume ls`, `ls installer/docker/secrets`). |
| **Update / sync** (`sync-deployment.sh` + compose build) | **partial** | `sync-deployment.sh` is a legacy self-rsync no-op in the current model (§3). Actual updates = `git pull main` + `docker compose up -d --build` + auto-`prisma migrate`. No versioning, no CI, no pinned ref. |
| **Backup / restore** | **partial** | Control-plane Postgres is backed up encrypted, scheduled, and restore-verified (§4). But default store is same-machine MinIO, customer data/mail/functions/registry/secrets are **not** covered, and restore is manual-only. |
| **Release / versioning** | **missing** | `.github/workflows/` is **empty** (verified in both trees; public repo has no `.github`), no git tags, no release manifest, images all `:latest`, version fields static `1.0.0`. |
| **TUI quality** | **partial** | Three surfaces (color-coded shell bootstrap, `read`-prompt wizard, browser wizard + SSE). No true TUI. Good building blocks exist (§6). |

---

## 3. The update story, as it exists today

There is **no update pipeline**. An admin applies repo improvements to an installation by hand:

1. **`cd /opt/fidscript-deploy && git pull`** (or the bootstrap's step-5 `fetch/checkout/pull main`).
   The clone is `--depth 1` on `main`, **no pinned sha**, so "latest" is whatever `main`
   points at at pull time.
2. **`docker compose -f installer/docker/docker-compose.yml up -d --build`** — rebuilds:
   - `fidscript-api` from `context: ../..` = the repo root (fresh source each build),
   - `fidscript-console` from `context: /home/ken/projects/apps/fidscript-deploy` (**a dev
     absolute path — not the deployment tree**, §1.3/F1),
   - `fidscript-acme-wildcard` from `./acme-wildcard`.
3. **DB migrations apply automatically on api start:** `api-entrypoint.sh:31-63` runs
   `prisma migrate status` → on "schema up to date" skips; on "failed migrations" it
   `migrate resolve --rolled-back` each and re-deploys; otherwise `migrate deploy`. Skippable
   with `SKIP_MIGRATIONS=1`. Seeding is idempotent (`prisma/seed.ts`, `SKIP_SEED=1` to skip).

**Consequences:**
- **Images are not versioned** — all three platform images tag `:latest`
  (`docker-compose.yml:376,414,755`). There is no immutable image to roll back to and no
  way to know which source commit a running `:latest` was built from (no build stamp is
  persisted; `main.ts:127-131` computes `API_BUILD_STAMP` at runtime only).
- **Skipping a version is undetectable and dangerous.** Because there is no version manifest,
  changelog, or migration-ordering guard, pulling from an older base to a newer one (or
  skipping a commit that carried a one-off migration) surfaces only as a failed
  `prisma migrate deploy` at api boot — and the entrypoint's "resolve failed migrations"
  path (`api-entrypoint.sh:47-58`) will *auto-mark them rolled-back and re-run*, which can
  silently reconcile a half-applied migration. There is no human gate.
- **No rollback story.** A bad `git pull` + rebuild is not reversible: the previous
  `:latest` image is overwritten (or orphaned), and the DB has already migrated forward.
- **`sync-deployment.sh` is vestigial here.** It rsyncs `REPO_DIR → TARGET` (default
  `/opt/fidscript-deploy`) with `--delete` and platform-file excludes. In the current model
  the repo checkout *is* the deployment dir, so running it in place is a self-copy no-op.
  It matches the older "deployment dir is a copy" architecture and is referenced only in
  `docs/PLATFORM_AUDIT_2026-12-02.md` as legacy.
- **`fidscript update` (CLI) is self-update only.** `apps/cli/src/commands/update.ts`
  upgrades the *CLI package* from the platform registry's `dist-tags.latest`; it does **not**
  apply platform improvements, run `sync-deployment`, or rebuild images. There is **no
  `fidscript platform-update`** command (verified: no such command registered).
- **The `fidscript` CLI itself is not on the production `PATH`** (`/usr/local/bin` has no
  fidscript entries), so even the self-update path is not the operator's day-to-day surface
  on this host.

---

## 4. The backup / restore story, as it exists today

**What it covers** (`platform-backup.service.ts`): the **control-plane Postgres DB only**
(`pg_dump --format=custom` of the `fidscript` database) plus a JSON manifest enumerating
`projects, cronJobs, domains, users, organizations, deployments, credentials` with row
counts. Encryption:
- Postgres dump: **AES-256-GCM, per-file PBKDF2 (SHA-512, 100k iters, 32-byte salt)** —
  `salt(32)||iv(12)||authTag(16)||ciphertext` (`encryptLargeFile`, `:559-569`).
- Manifest: CryptoService format `base64(iv):base64(authTag):base64(ct)` (`:585-587`).

**Schedule / store / verify** (`platform-backup-scheduler.service.ts`, `backup-store.ts`):
- Daily backup `0 2 * * *` UTC (`PLATFORM_BACKUP_CRON`); weekly restore-verify
  `0 4 * * 0` UTC (`PLATFORM_BACKUP_VERIFY_CRON`). Redis-locked against double-fire.
- Default destination = **the platform's own MinIO, `backups-platform` bucket, on the same
  machine** (`InternalMinioStore`). An admin can point it at any S3-compatible off-server
  store (Wasabi/B2/R2/remote MinIO); the config is stored *encrypted* as a platform-level
  Secret and is only saved after it passes a connection probe (`setDestination`, `:249-256`).
- **Retention** default 30 days (`PLATFORM_BACKUP_RETENTION_DAYS`), enforced on every run.
- **Restore verification** (`verifyLatestBackup`, `:273-412`): downloads + decrypts the
  newest dump into a **scratch database**, `pg_restore`s it, counts every table the manifest
  promised, and drops the scratch DB. A backup that can't restore is treated as a failure.
- Optional Telegram alerts on success/failure (`TELEGRAM_BOT_TOKEN`+`TELEGRAM_CHAT_ID`).

**Admin surface** (`platform-backup-admin.controller.ts`): `GET/POST admin/platform-backup`
— `status`, `run`, `verify-restore`, `events`, `destination` (POST/DELETE), `destination/test` —
all behind `JwtAuthGuard + PlatformAdminGuard`, roles `ADMIN/OWNER`.

**Restore path (manual, `docs/SECURITY.md §4` + `scripts/decrypt-backup.mjs`):**
1. Pull the newest `postgres/*.dump.gz.enc` and `manifests/*.json.enc` from the
   (preferably off-server) destination.
2. `ENCRYPTION_KEY_FILE=<…>/secrets/encryption_key node scripts/decrypt-backup.mjs in.dump.gz.enc out.dump.gz`
   (the script auto-detects the dump frame vs manifest format, `decrypt-backup.mjs:90-101`).
3. `gunzip out.dump.gz`; `pg_restore --format=custom --clean --if-exists` into a fresh DB.
4. Check `tableCounts` against the manifest.
5. Re-issue everything the backup does *not* carry.

**Gaps vs a full VPS-migration package — persistent state NOT covered** (from
`docker volume ls` on the live host and the compose `volumes:` block):

| Not in backup | Why it matters for a VPS migration |
|---|---|
| Per-project **customer Postgres databases** | SECURITY.md explicitly scopes them out ("backed up separately on demand") — no such automation exists in-tree |
| **Stalwart mail data** (`fidscript_stalwart`, RocksDB) | user mailboxes/messages live here; not restored by the control-plane dump |
| **MinIO object store** (`fidscript_minio`) | customer files *and, by default, the backups themselves* (same-machine store) — losing the volume loses both |
| **Deployed edge-function handlers** (`fidscript_functions`) | a pruned/rebuilt daemon or fresh VPS loses every deployed function's code |
| **Image registry contents** (`fidscript_registry_data`, + the `172.24.0.6:5000` registry images) | built customer app images live only on the host daemon/registry; a fresh VPS has none of them |
| **Traefik dynamic config + certs** (`traefik/dynamic/*`, `traefik/certs/wildcard`, `fidscript_acme_dns/http`) | routing + ACME account/cert state — not backed up |
| **`secrets/` + `.env` + `api.env`** (all credentials, `ENCRYPTION_KEY`, `fidscript_setup_token`, CF token, etc.) | the decryption key for the backups is on the same machine; a VPS migration that doesn't carry these cannot decrypt *or* even log in |
| **Redis / NATS** (`fidscript_redis`, `fidscript_nats`) | declared volatile/re-derivable; queues/sessions reset |
| **Add-on volumes** (instant `self-hosting_*`, whatsapp `next-mavens-evolution-api_*`, `fidscript_grafana/loki/prometheus_data`) | each add-on's own data plane is out of scope |

**Net:** the platform backup is a solid, verified **control-plane** backup; it is *not* a
VPS-migration package. A true migration additionally needs the host's Docker images, the
registry, all named volumes above, `secrets/`+`.env`+traefik state, and DNS/Cloudflare
records — none of which are captured or packaged.

---

## 5. Domain independence

The install is **env-driven in principle but hard-defaults to the fidscript.com family in
practice.** Knobs and their status:

| Knob | Where | Default / hard-coded value | Independent of fidscript.com? |
|---|---|---|---|
| `PLATFORM_DOMAIN` / `DOMAIN` | `.env`, compose interpolation `${PLATFORM_DOMAIN:-deploy.fidscript.com}` | empty on bootstrap → falls back to `deploy.fidscript.com` (api env), `fidscript.com` (acme-wildcard loop) | **No** — empty bootstrap yields fidscript.com defaults, not "unconfigured" |
| `PROJECT_SUBDOMAIN_ZONE` | `docker-compose.yml:494`, committed `.env:8` = `fidscript.com` | `fidscript.com` | **No** — committed default pins project subdomains to fidscript.com |
| `PLATFORM_MAIL_HOST` | `.env` (`mail.${PUBLIC_IP}` on bootstrap; `mail.deploy.fidscript.com` default in api) | IP-based on bootstrap | yes |
| `SMTP_FROM` | `install.sh:356` default `noreply@fidscript.com` | fidscript.com | **No** default |
| `REGISTRY_PUBLIC_HOST` | `docker-compose.yml:505` default `https://registry.fidscript.com` | fidscript.com | **No** default |
| `INSTANT_PUBLIC_API_HOST` / `INSTANT_DASH_HOST` | `docker-compose.yml:602-603` default `apiinstant.deploy.fidscript.com` / `instant.deploy.fidscript.com` | fidscript.com | **No** default |
| `CORS_ORIGIN` | `docker-compose.yml:486` default `https://deploy.fidscript.com,…` | fidscript.com | **No** default |
| `WEBMAIL_BASE_URL` | `docker-compose.yml:556` (empty → `https://webmail.<PLATFORM_DOMAIN>`) | derived | yes (optional) |
| `ACME` email | `traefik.yml` committed = `admin@fidscript.com`; wizard writes `$ADMIN_EMAIL`; acme-wildcard `ACME_EMAIL` default `admin@fidscript.com` | fidscript.com | **No** in the committed static config |
| Cloudflare | wizard (optional, skippable → manual DNS + HTTP-01 LE); `/setup` API `DnsStep` **requires** a CF zone | optional in shell, required in browser flow | mixed |
| Traefik dynamic files **shipped in git** | `traefik/dynamic/platform.yml` (11× `fidscript.com`), `products.yml` (28×) | the *production* domain, committed | **No** — a fresh clone boots with fidscript.com routing until overwritten |

**Optional (safe to leave):** `WEBMAIL_BASE_URL`, `REGISTRY_USERDB_FILE`,
`REGISTRY_MANAGED_SCOPES`, `FUNCTIONS_SANDBOX_NETWORK`, `DEPLOY_RESOURCE_*`, `SKIP_SEED`,
`SKIP_MIGRATIONS`, add-on secret overrides. **Hard fidscript.com dependencies:**
`PROJECT_SUBDOMAIN_ZONE`, `REGISTRY_PUBLIC_HOST`, the Instant public hosts, `CORS_ORIGIN`,
`SMTP_FROM`, the ACME email, and the committed dynamic routing files. A fully
domain-independent install today requires manually overriding ~8 env vars *and* clearing the
committed fidscript.com Traefik routes; the installer does not do this.

---

## 6. TUI assessment

**Current UX is three separate surfaces, none of them a TUI:**

1. **Shell bootstrap** (`install.sh`) — a color-coded, *no-questions* step runner
   (titles `── 1 — Privileges ──`, ✓/!/✗ glyphs, progress `\r` waits). Good structure, but
   it makes zero decisions the operator should make (IP, OS, branch) and truncates the
   build log to 20 lines.
2. **Shell wizard** (`setup-wizard.sh`) — classic `read -r` prompts with a banner, masked
   password, and a review step. Functional but plain; password min-length is the only
   validation; no dry-run, no progress bar, and it exits *before* starting the stack,
   handing the operator a raw `docker compose up` command.
3. **Browser `/setup`** — the most polished: a Next.js wizard with SSE live progress
   (`operations/:id/stream`), a one-time token gate, and per-step validation
   (`GET /installation/validate`). This is where the real "guided install" UX lives.

**What already exists to build a polished TUI on:**
- A **machine-readable catalog**: the add-on `addon.yml` flat manifests and the API's
  `readAddonManifests()` (`application-manifest.reader.ts`) — a TUI can list/enable
  features from the same source the API uses.
- **`installer/features/manifest.yml`** — a core-vs-addon feature catalog (id, kind,
  composeFile, containers, env, secrets, healthCheck, independent) that is *intended* to be
  the single source ("the installer, the API's application catalogue, and `fidscript
  install <feature>` all read from this one place") — but it is **untracked/local-only and
  nothing currently consumes it**. It is the natural data model for a TUI.
- **The CLI** (`apps/cli`, `commander`) is the right host for a TUI subcommand; it already
  talks to the API and can run the installer's scripts (`INSTALLER_DIR` is mounted into the
  api). A `fidscript setup`/`fidscript apply` TUI could drive `addons.sh` + compose.
- **The `/installation` API** (discover/status/validate/SSE/configure) is a ready-made
  backend for any TUI: a terminal client can mirror the browser wizard one-for-one and add
  the missing "start the stack now" step.
- **Ops TUI pieces** already exist as scripts: `health-check.sh`,
  `docker-space-maintenance.sh`, `rotate-jwt-secret.sh`, `configure-firewall.sh` — natural
  TUI menu items.

**Gaps a TUI would have to close:** actually launching the stack (wizard doesn't), reporting
compose build progress (bootstrap hides it), driving add-on selection off the real
`applications/` catalog (wizard points at a dead path), and a rollback/version view
(none exists, §3).

---

## 7. Findings & risks

Severity: **blocker** (prevents a clean install / data loss), **major** (correctness,
security, or operability gap on the primary path), **minor** (edge case / cosmetic /
documentation debt). All evidence is `file:line` unless marked "observed."

**F1 — BLOCKER — Dashboard image builds from a dev-machine absolute path, not the deployment tree.**
`installer/docker/docker-compose.yml:748` (working) / `:704` (committed + public):
`build.context: /home/ken/projects/apps/fidscript-deploy`, `dockerfile: Dockerfile`. On any
fresh VPS that path does not exist, so `docker compose up -d --build` fails to build
`fidscript-console`, and the bootstrap aborts at step 11 (`install.sh:504-506`). Observed in
production: the running console image (`fidscript-console:latest`, built 2026-12-15) was
built from that dev path while the api image (`:latest`, 2026-12-16) was built from
`/opt/fidscript-deploy` — the two platform images come from *different source trees*.

**F2 — BLOCKER — `acme-wildcard` build context is not in git / the public repo.**
`docker-compose.yml:373-375` builds `./acme-wildcard`, but `git status` shows
`installer/docker/acme-wildcard/` as untracked and the public raw URL 404s. A fresh clone
cannot build `fidscript-acme-wildcard` → compose up fails. (Static; not executed.)

**F3 — BLOCKER — `installer/config/` (nats-server.conf, stalwart/config.json, services.tsv) is absent from git and the public repo.**
Compose requires `../config/nats-server.conf` (`:211`) and
`../config/stalwart/config.json` with `create_host_path:false` (`:314-319`); the wizard DNS/
summary require `config/services.tsv` (`dns.sh:14`). None are tracked or public; they exist
only hand-made in prod. A fresh clone's nats/stalwart cannot start and the wizard's
DNS/summary are silent no-ops.

**F4 — MAJOR — No release/versioning/CI: updates are unpinned `main` + `:latest` images + auto-migrate.**
`.github/workflows/` is empty (verified both trees; public repo has no `.github`); no git
tags; all platform images `:latest`; `install.sh` clones `main --depth 1` with no sha
(`install.sh:37,193`). A skipped version is undetectable, and `api-entrypoint.sh:47-58`
auto-resolves "failed migrations" as rolled-back and re-runs them with no human gate.
There is no rollback path and no build stamp persisted on the image.

**F5 — MAJOR — Platform backup is control-plane-only and same-machine by default; not a migration package.**
`platform-backup.service.ts` dumps only the `fidscript` DB; default store is the local
MinIO `backups-platform` bucket (`backup-store.ts:54-95`). Uncovered persistent state:
customer DBs, Stalwart mail, MinIO objects (incl. the backups), deployed functions
(`fidscript_functions`), the image registry + built images, traefik config/certs,
`secrets/`/`.env` (incl. the `ENCRYPTION_KEY` that decrypts the backup), redis/nats, and
all add-on volumes (§4). Restore is manual (`scripts/decrypt-backup.mjs`), with no
automated restore endpoint.

**F6 — MAJOR — Admin seed password is the platform's AES-256 key.**
`install.sh:348` writes `ADMIN_PASSWORD=${ENCRYPTION_KEY}`; the bootstrap's admin password
*is* the base64 master key. Rotating the key invalidates the admin credential and vice
versa; and the wizard writes the admin password in cleartext to `.env`
(`setup-wizard.sh:436`). `docs/SECURITY.md` notes the rotation hazard and proposes a
dual-key (`ENCRYPTION_KEY_PREV`) that is **not implemented** (no such env in tree).

**F7 — MAJOR — Bootstrap has an unbound-variable abort on re-run with add-ons.**
`install.sh:516` calls `${INSTALLER_DIR}/scripts/addons.sh` but `INSTALLER_DIR` is never
assigned (single occurrence, no definition). Under `set -Eeuo pipefail` a re-run of the
bootstrap after add-ons were enabled dies mid-step-11. First runs are unaffected (no
`FIDScript_ADDONS` line yet).

**F8 — MINOR — Shell wizard add-on discovery and DNS/summary are dead on a fresh clone.**
Wizard looks in `installer/addons` (`setup-wizard.sh:205`) — not in git (tracked home is
`applications/`), so step 5 always reports "no add-ons"; and `create_dns_records`/
`print_summary` iterate a missing `services.tsv` (`dns.sh:14`), printing nothing. The API
reader handles the fallback; the wizard does not.

**F9 — MINOR — Committed Traefik dynamic files ship production fidscript.com routing.**
`traefik/dynamic/platform.yml` (11× `fidscript.com`) and `products.yml` (28×) are tracked in
git with the *live* domain; a fresh clone boots with fidscript.com routers until
`/setup`/the wizard overwrite `platform.yml` (`products.yml` is only overwritten if a
non-existent `installer/config/traefik/products.yml` is present, `install.sh:477-483`).

**F10 — MINOR — `health-check.sh` endpoint checks are silently skipped on real installs.**
It sources `$INSTALL_DIR/.env` with `INSTALL_DIR=/opt/fidscript` (a symlink the bootstrap
creates but which is *absent* in prod — observed), and on a real install the check file is
`installer/docker/.env`, so `check_endpoints` warns "No .env file found" and skips the
domain reachability tests (`health-check.sh:91-96`). Matches the prior audit's F10 note.

**F11 — MINOR — Certificate-verification helper reads a path/resolver that can't be right.**
`TraefikCertProvider.isCertificateActive` (`traefik-cert.provider.ts:40-59`) reads
`/acme-dns/acme.json` **inside the api container** (the acme volume is not mounted into
api) and looks up key `acme['myresolver']` (the real resolvers are
`letsencrypt-dns`/`letsencrypt-http`). `waitForCertificate` would always time out; it is
currently unused (the certificate step is a no-op), so this is latent, not active.

**F12 — MINOR — Bootstrap health-wait is optimistic and slow.**
`is_service_healthy` counts a service "healthy" if it is merely *running*
(`install.sh:533-541`), and the 7 core services each get a 5-min cap sequentially
(up to ~35 min) before it reports "continuing anyway."

**F13 — MINOR — Cloudflare is optional in the shell wizard but effectively required in the browser flow.**
`DnsStep.validate` (`installation-steps.ts:29-35`) fails without a Cloudflare zone for the
domain; the `dnsMode` field is accepted but no manual-DNS execution path exists in the API.
The shell wizard's "manual (HTTP-01 SSL)" branch (`setup-wizard.sh:550-559`) has no API
equivalent.

**F14 — MINOR — Production is ~3 weeks behind source and was not installed by this tooling.**
`/opt/fidscript-deploy` is a shallow clone at `5e38073` (2026-11-27) with local edits; the
source tree is at `96adba4` (2026-12-14) with more uncommitted edits. `/opt/fidscript` and
`/usr/local/bin/fidscript*` do not exist, so the live host was stood up by hand / an older
flow. "Works-as-claimed" is therefore asserted for the add-ons (observed running), not for
the bootstrap/wizard on this host.

**F15 — MINOR — `sync-deployment.sh` is a legacy self-rsync no-op in the current model.**
It rsyncs the repo into `/opt/fidscript-deploy` (itself) with `--delete`, excluding the
platform files; it matches the retired "deployment dir is a copy" architecture and is
referenced only in the prior audit doc. It is not called by any CLI/API command.

**Unprovable here (stated, not assumed):**
- A clean-VPS end-to-end install was **not executed**; F1–F3 are static
  (tracked-file vs required-file) conclusions, strong but not observed.
- Whether the *committed* (public) versions of `install.sh`/`setup-wizard.sh` (which are
  shorter than the local working-tree copies) hit the same blockers is inferred from the
  compose/manifest gaps, not from re-running the public scripts.
- Backup *restore* was not run against a scratch DB in this audit (would be mutating);
  the code path is complete and is exercised weekly in prod by `verify-restore`
  (`platform-backup-scheduler.service.ts`), but I did not inspect its live event log.

---

### Appendix — non-mutating commands used (evidence provenance)

```
git ls-files installer/ ; git status --porcelain ; git show HEAD:installer/docker/docker-compose.yml
curl -s https://api.github.com/repos/Mkid095/fidscript-deploy/contents/{,installer/installer/docker}
curl -s https://raw.githubusercontent.com/Mkid095/fidscript-deploy/main/installer/scripts/install.sh
docker ps --format '{{.Names}} {{.Image}}' ; docker images | grep fidscript
docker inspect fidscript_api fidscript_dashboard fidscript-console:latest fidscript-api:latest
docker volume ls ; git -C /opt/fidscript-deploy rev-parse --is-shallow-repository
ls -la /opt /opt/fidscript-deploy/installer/{config,addons,docker} /usr/local/bin
```
