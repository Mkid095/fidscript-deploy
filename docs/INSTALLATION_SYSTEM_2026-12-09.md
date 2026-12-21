# The FIDScript installation system — state of play and the per-feature plan
**Date:** 2026-12-09 · **From:** the platform team

This answers two questions, and sets up the next:

1. **What is the actual progress on the FIDScript system, and are we ready for a
   real installation system?**
2. **How is each feature set up today, so it can be installed / understood /
   fixed independently?**

Every fact below was read from the running tree on 2026-12-09. Where something
is broken, it says so plainly.

---

## 1. The progress, honestly

### What is live and working
- **The deployment engine, the edge, the data layer, mail, the registry, and
  Instant are all running** on the host — 33 containers up. The two faults
  found this week (the pgbouncer → Postgres SCRAM mismatch that was crash-looping
  the API, and the Traefik catch-all that swallowed the Instant hostnames) are
  both fixed and verified.
- **A container watchdog** now restarts any faulty container automatically
  (5-minute cooldown, env-toggleable) and the System screen shows it: a fault
  banner, per-container health/restarts/Logs/Restart.
- **Per-project observability** (request tracking + app logs) is in the API, in
  the console (Deployments → Traffic & Logs), and in the CLI
  (`fidscript observability …`).

### What is NOT ready for a clean installation system
The modular **design** is good — the add-on architecture (a manifest + a
compose fragment + per-addon secrets + `addons.sh` + UI-driven enablement) is
the strongest part of the platform. But the **front door is broken** in ways
that mean a fresh VPS cannot complete an unmodified install today. The
self-hosting audit (`docs/PLATFORM_AUDIT_2026-12-02.md`) names ten blockers;
they are still open:

| # | Blocker | Status |
|---|---|---|
| 1 | No Prisma migrations in the API image | open |
| 2 | Dashboard build context points at the author's laptop path | open |
| 3 | Deleted `installer/config/*` still mounted and read | open |
| 4 | Committed live credentials (a Gmail pair in `.env`, a Grafana admin user, a live Evolution key) | open |
| 5 | Stalwart dev-fallback hash in code | open |
| 6 | Hardcoded `deploy.fidscript.com` in the provisioning service | open |
| 7 | `install.sh` references an undefined variable in the addon-apply block | open |
| 8 | No CI / smoke test proving `install.sh` works on a blank VM | open |
| 9 | Two secret generators (`install.sh`, `setup-wizard.sh`) disagree | open |
| 10 | The app-catalogue reader pointed at a deleted directory, so the dashboard-driven install was blind | **fixed this round** |

**Bottom line:** we are ready to *build* the installation system — the pieces
exist. We are not ready to *trust* it yet, because the front door (items 1–9)
needs repair before "install every feature separately" can mean anything on a
stranger's machine.

---

## 2. How each feature is set up today

The machine-readable version lives at
**`installer/features/manifest.yml`** — one entry per feature: its compose
file, its containers, the env it reads, the secrets it needs, its health
check, and whether it can be installed independently. That file is the seed
for a future `fidscript install <feature>` reconcile command.

| Feature | Where it is set up | Containers | Independently installable? |
|---|---|---|---|
| Deployment engine | core compose (`installer/docker/docker-compose.yml`) | `fidscript_api`, `fidscript_dashboard` | it **is** the platform |
| Edge (routing + certs) | core compose | `fidscript_traefik`, `fidscript_acme_wildcard` | it **is** the platform |
| Data layer | core compose | `fidscript_postgres`, `fidscript_pgbouncer`, `fidscript_redis`, `fidscript_nats`, `fidscript_minio` | it **is** the platform |
| **Email / Stalwart** | **core compose (welded in)** | `fidscript_stalwart` | **No** — the one product operators would most want optional is the least separable |
| **Instant BaaS** | `applications/instant/docker-compose.addon.yml` | `fidscript_instant_server/console/postgres` | **Yes** — clean enable/disable; API degrades without it |
| **WhatsApp** | `applications/whatsapp/docker-compose.addon.yml` | `fidscript_evolution_api`, `fidscript_whatsapp_*` | **Yes (core part)** — its `management` layer is BYO-image |
| **Registry (npm + Maven)** | `applications/package-manager/docker-compose.addon.yml` | `fidscript_npm_registry`, `fidscript_maven_repository` | **Yes** — but the API/console defaults still point at the legacy `nextmavens-verdaccio`, so "installed" ≠ "what the API talks to" unless overridden |
| **App-runtime image registry** | `applications/app-runtime/docker-compose.addon.yml` | `fidscript_registry` | **Yes** — the durable build-queue/runner is not included yet |
| **Observability** | `applications/observability/docker-compose.addon.yml` | `fidscript_prometheus/grafana/loki/promtail/cadvisor` | **Yes** |

Two structural problems stand out:

- **Email is welded into core.** The cleanest "feature" (Stalwart) is the one
  you cannot turn off without editing the core compose file. Making it an
  add-on is the single highest-value separation fix.
- **The registry identity is split.** The add-on installs
  `fidscript_npm_registry`, but the API's default `REGISTRY_INTERNAL_URL`, the
  console, and the generated `.npmrc` all assume the legacy
  `nextmavens-verdaccio` / `registry.fidscript.com`. One name has to win.

---

## 3. The secrets problem (why things keep silently breaking)

There is **one intended source of truth — `installer/docker/secrets/` — but it
has drifted.** Today the values are scattered across:

- `installer/docker/.env` (some vars only live here)
- `installer/docker/secrets/api.env` (consumed by the API via `env_file`)
- `installer/docker/secrets/*.txt` (Docker-secrets mechanism, for root services)
- compose-file defaults (`${VAR:-fallback}`)

That scatter is exactly what caused this week's silent breakage: blank
`MINIO_*`, `POSTGRES_PASSWORD`, `REDIS_PASSWORD` in the compose `.env`; and a
`pgbouncer_userlist.txt` that no longer matched Postgres's password, which
crash-looped the API at 4,000+ restarts.

**The fix is a single generator:** one place derives every secret at
install time, writes it once to `docker/secrets/`, and every service (and the
API's `api.env`) consumes it from there — never a second source. The manifest
(`installer/features/manifest.yml`) lists each feature's secrets so the
generator knows the full set. This is the one prerequisite that stops the
class of "a value quietly went missing and a service died" entirely.

---

## 4. The recommended order (the roadmap)

1. **Repair the front door** (audit items 1–9): migrations in the image, the
   build context, the deleted `installer/config`, credential rotation, the
   `install.sh` variable, a smoke test, one secret generator. This is the
   no-architecture week the audit called Phase 0–2.
2. **Centralize secrets** (above), driven by the manifest's `secrets:` lists.
3. **Re-express the three legacy stacks as first-class features:** Instant,
   WhatsApp, and the registry are already add-on-shaped; the remaining work is
   making the API/console defaults resolve to *the installed* feature, not the
   legacy name.
4. **Un-weld email:** move Stalwart into `applications/email/` as an add-on
   with its own compose fragment + secrets + health check, and have the API
   treat mail as an optional capability (it already degrades gracefully).
5. **Build the reconcile command:** `fidscript install <feature>` /
   `fidscript features status` reads `installer/features/manifest.yml`, checks
   each feature's containers + env + health check against what is actually on
   the machine, and reports "should be up vs is up" per feature — the
   "understand / fix it independently" surface you asked for.

Each of 2–5 is a bounded piece of work that can land and be verified on its
own; 1 is the gate that makes the rest meaningful on a fresh machine.
