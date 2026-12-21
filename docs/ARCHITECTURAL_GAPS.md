# FIDScript — Architectural Gaps & Target-State Analysis

Phase-1 integrator. This doc synthesizes the eight audit documents
(`PLATFORM_INVENTORY`, `SERVICE_DEPENDENCY_MAP`, `DEPLOYMENT_ARCHITECTURE`,
`CONFIGURATION_INVENTORY`, `PERSISTENT_DATA_INVENTORY`, `EXTERNAL_DEPENDENCIES`,
`INSTALLER_AUDIT`, `PRODUCTION_RECONCILIATION`) into: a portability verdict,
the gap list against the target architecture, and a sequenced P0 plan.
Read it with those eight; claims here point back into them.

## 1. Verdict

**FIDScript is packageable as one platform, and ~80% of the machinery already
exists.** What a one-line install needs on a clean VPS is already present in
the repo: bootstrap (`install.sh` v2.1.0), interactive wizard + in-browser
`/setup`, add-on manager (`fidscript-addons` over per-add-on compose files),
machine-readable feature catalog (`installer/features/manifest.yml`), a
platform backup service (encrypted, scheduled, with a manual restore script),
and a deployment engine capable of blue-green + watchdog + domain repair.

**But as of today (2026-12-21) a fresh public clone cannot install the
platform.** The one-line command's promise currently holds only on machines
that carry this development tree. The three hard blockers are all
"repo-not-ship" defects, not architecture defects (below). After fixing
those, the remaining work is *engineering* (versioned releases, migration
package, TUI, config single-sourcing), not redesign.

### 1.1 How easy is "install on someone else's VPS" **today**
Hard, and it fails. A clean VPS would:
1. Clone the public repo (works — `github.com/Mkid095/fidscript-deploy` is
   public; `install.sh` is fetchable, and the API also serves it at
   `https://fidscript.com/install.sh`).
2. Run `install.sh` → installs Docker, writes `.env`, then
   `docker compose up -d --build` → **fails**: the dashboard build context is
   an absolute dev-machine path (`installer/docker/docker-compose.yml:748`,
   `context: /home/ken/projects/apps/fidscript-deploy`), the
   `acme-wildcard/` build context is **untracked in git** (404 on the public
   repo), and `installer/config/` (nats-server.conf, stalwart config,
   services.tsv, products.yml template) is **absent from git** — so nats and
   stalwart cannot start from a fresh checkout, and the wizard's
   DNS/summary/addon steps silently no-op (`INSTALLER_AUDIT.md` §1, §7 F-1..F-3).
3. Even if the build succeeded: images are `:latest`-style and unpinned,
   there is no release channel, and the in-browser setup flow requires a
   Cloudflare API token to do anything domain-related — the only DNS
   provider wired (`EXTERNAL_DEPENDENCIES.md` §3).

### 1.2 How easy is it **after the P0 list below**
A fresh 4–8 GB Ubuntu 24.04 / Debian 12 VPS: one-line install → interactive
wizard (shell today, TUI later) → point at your own domain (manual DNS
records; Cloudflare token *optional*) → healthy console at your domain in
roughly the time of two image builds (30–60 min). Everything else —
update, backup, migrate — has a defined shape (§3) but is not yet built.

## 2. The P0 blocker list (each verified, each cheap)

| # | Blocker | Evidence | Fix (size) |
|---|---|---|---|
| P0-1 | Dashboard build context hardcoded to `/home/ken/…` | `installer/docker/docker-compose.yml:748` | Build context = compose dir's repo root (`..`), i.e. the same pattern the API service already uses. ~5 lines. |
| P0-2 | `installer/docker/acme-wildcard/` (Dockerfile + loop.sh) untracked | `git ls-files` empty; public raw URL 404 | `git add` both files. |
| P0-3 | `installer/config/` (nats conf, stalwart config.json, services.tsv, products.yml template) untracked/absent | referenced by compose but missing from git; public 404 | Track it; make the installer generate the template when absent. |
| P0-4 | 264 modified + 172 untracked files sit uncommitted on the dev tree; public `main` @ `96adba4` lags the dev reality by months of work | `git status` | A release-hygiene pass: commit the installer-critical set first (P0-2/3), then batch the rest. |
| P0-5 | Committed secret leaks in the repo (real key in `whatsapp-api.env.example`, a real Stalwart admin pair in `apps/webmail/.env.example`) | `EXTERNAL_DEPENDENCIES.md` §8 findings | Scrub to placeholders + rotate the exposed credentials. |
| P0-6 | No versioning/CI: `:latest` images, unpinned shallow `main` clone, empty `.github/workflows` | `INSTALLER_AUDIT.md` §3 | Tag releases (`vX.Y.Z`), pin installs to a tag, add a GitHub Actions release build + checksums. |

P0-1..P0-4 together are "make the public repo installable" — a 1–2 day
effort that unblocks everything else. P0-5/P0-6 are the security/release
foundation.

## 3. Gaps against the target architecture (the §5–§12 asks)

### 3.1 Update system — gap: MEDIUM
Exists: manual `git pull` + `compose up -d --build` + auto-prisma-migrate in
`api-entrypoint.sh`; CLI `fidscript update` (self-update only).
Missing: release-channel discovery, version pinning, pre-update backup
gate, rollback of *platform* (not just customer-app) generations,
human-gated migration step, release notes. **Recommendation:** reuse the
deployment engine's own blue-green vocabulary for the platform's own
containers (candidate→verify→promote/drain, see
`DEPLOYMENT_ARCHITECTURE.md` §5.3) — a `fidscript update` that downloads a
signed release tag, builds candidates, verifies, promotes; with a
pre-update encrypted snapshot (§3.3) as the rollback point.

### 3.2 TUI — gap: MEDIUM
Exists: three surfaces (bootstrap shell wizard with `read` prompts, in-browser
`/setup` with an SSE API, `fidscript-addons` CLI). Missing: one coherent
interactive terminal flow. **Recommendation:** build a real TUI on top of
the *existing* `/installation` SSE endpoint + `installer/features/manifest.yml`
(flat, machine-readable — the data layer is ready); the browser wizard stays
as a fallback. No new backend surface needed.

### 3.3 Backup ≠ migration — gap: HIGH (the biggest missing piece)
Exists: `PlatformBackupService` — daily 02:00 UTC, AES-256-GCM+PBKDF2,
30-day retention in MinIO `backups-platform`, weekly restore-verify, manual
restore via `scripts/decrypt-backup.mjs`. **But it covers only the
control-plane `fidscript` DB.** Not covered: the 11 `proj_*` customer
databases, Stalwart mail data/spools, MinIO objects (including the backups
themselves), the functions volume, registry manifests, `secrets/` + `.env`,
redis/nats state, the Instant stack's own data, WhatsApp/Evolution data
(currently **unbacked entirely** — 4 instances / ~1,682 chats).
Exists separately: the Instant DB alone is backed up offsite (daily age
→ B2; the age key sits *outside* every backup).
**Recommendation (spec §12):** a versioned, encrypted **migration package**
= everything in `PERSISTENT_DATA_INVENTORY.md` §1–§11 with a `manifest.json`
(version, component versions, checksums, secrets-attestation), a
maintenance-mode/consistency-snapshot start (pause workers, quiesce writes,
one coordinated dump+copy), and `fidscript migrate export/import/verify`
commands on the existing CLI. Until that ships, "VPS migration" =
re-provision destination, run the installer in migration mode, stream this
package, restore, verify against a report.

### 3.4 Domain independence — gap: LOW (mostly done)
Core is `.env`-driven (`PLATFORM_DOMAIN`, `DOMAIN`, `PROJECT_SUBDOMAIN_ZONE`,
`REGISTRY_PUBLIC_HOST`, `WEBMAIL_BASE_URL`, …). Residual: **7 files need
hand-edits** on a foreign-domain install (committed `products.yml` routers,
static `traefik.yml`, two compose literals, whatsapp `frontend.conf`/
`frontend.dist`, observability Grafana user, webmail cookie code,
`brand-logo.ts` hotlink) plus the non-env Stalwart IP literal `10.0.8.2`
(`CONFIGURATION_INVENTORY.md` §7, `EXTERNAL_DEPENDENCIES.md` domain scan).
Cloudflare: optional to install, effectively mandatory to *use* — no second
DNS provider is wired; the lego wildcard loop sleeps forever without the
token. **Recommendation:** wire manual-DNS-only mode (no token → skip ACME
loop, serve the wizard a "your records" sheet, health-check until the
certificates appear — the wizard already has a `dns.sh` skeleton for this).

### 3.5 Configuration architecture — gap: LOW-MEDIUM
Nine "one source of truth" violations documented
(`CONFIGURATION_INVENTORY.md` §7): domain in 3+ places with 3 divergent
code defaults, postgres password in 4 copies, registry identity in 5 places
across two generations, secrets dir written by two different flows.
**Recommendation:** the `.env` at `installer/docker/.env` is already the de
facto single writer; formalize it as *the* config surface (env-generator +
`fidscript config get/set/validate` in the CLI) and demote everything else
to derived artifacts.

### 3.6 Production hygiene (our own host, not the product) — see
`PRODUCTION_RECONCILIATION.md`: 3 ad-hoc traefik containers in error loops
squatting ports 180/1443; orphaned `fidscript_registry` (manifests only);
unbacked Evolution WhatsApp data; `/opt` checkout 8+ commits behind with a
divergent `pgbouncer.ini`; 6.1GB of orphaned observability volumes. These are
operational cleanups, independent of packaging — but the "install/upgrade/
migrate" commands of §3.1/§3.3 are exactly the tools that would make such
drift detectable (`fidscript doctor`).

## 4. Sequenced plan (mapped to spec §19 milestones)

| Spec milestone | Scope after P0 | Notes |
|---|---|---|
| M1 audit | **done — this doc + the 8 audited docs** | |
| M2 target architecture | §3 decisions adopted as written (blue-green-for-platform, TUI-on-SSE, migration package, single `.env` surface) | small doc, 1 day |
| P0 list (§2) | **do this first — it is the gate for M3/M9** | 1–2 days |
| M3 installer improvements | P0 fixes + clean-VPS smoke test (spec §16.1 tests 1–2 on a fresh VM) | |
| M4 app lifecycle | `fidscript app list/install/update/remove` over the existing `fidscript-addons` + manifest | |
| M5 unified CLI | `fidscript status/doctor/backup/restore/migrate/update` (extend `apps/cli`, no new CLI — spec rule 4) | |
| M6 updates | release channel + pinned images + pre-update snapshot + platform blue-green | builds on P0-6 |
| M7 backup/migration | the §3.3 package + encrypted transfer + verification report | |
| M8–M10 | docs-from-real-commands, clean-VPS validation suite, security pass (P0-5 already half of it) | |

**Suggested first week of implementation:** P0-1..P0-5 (make the public
repo installable + scrub/rotate secrets) → run one clean-VM install → then
M6-lite (tags + checksums + `fidscript update` discovery) so users of
*today's* install get the update path. M7 (migration package) is the
highest-value *next* item after that, because "VPS moves without data loss"
is the platform's hardest promise and its biggest gap.

## 5. What is *not* a gap (preserve, per spec §20.1–2)
- The compose-based platform model (no Kubernetes — spec rule 15 holds;
  single-VPS is the product's target).
- The deployment engine, blue-green + watchdog + domain repair.
- The Stalwart email architecture (auto-integration, deliverability stack).
- The Instant data plane as an *add-on* (its being a separate fork repo is a
  documented external dependency, not a defect — pin it like any image).
- The existing backup service (extend it into the migration package; don't
  replace it).
