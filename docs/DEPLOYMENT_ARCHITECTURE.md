# FIDScript — Deployment Architecture

Phase-1 audit deliverable. Scope: how the deployment engine turns "a Git push or a
CLI trigger" into "a running, routed customer application" — the part of the
platform that must exist for any fresh install to actually *be* a platform, not
just a console. Evidence cited to file:line where possible; "observed" items
were verified on the production host.

## 1. Two distinct deployment models (do not conflate them)

| Layer | What | How |
|---|---|---|
| **Platform services** (api, dashboard, postgres, stalwart, …) | The FIDScript installation itself | One Docker Compose file: `installer/docker/docker-compose.yml`. API + dashboard images are **built from the monorepo root** at install/upgrade time (`build: context: ../..` → `apps/api/Dockerfile`, `apps/webmail`/dashboard Dockerfiles copy `packages/`, pnpm workspaces). |
| **Customer applications** (deployed apps) | Anything a project deploys | **Not compose.** The API's deployment engine creates each app container directly with the Docker CLI: build the app image, `docker run` on the platform network, publish routing through Traefik dynamic config. Observed: `fidscript-<slug>-<hash>` containers carry no compose labels (agent-verified in `PRODUCTION_RECONCILIATION.md` §1). |

The Docker control path: the API reaches the Docker daemon through a dedicated
sidecar, `fidscript_docker_tcp` (compose lines 5–14: `node:20-alpine` running
`node /proxy.js` — `docker-version-proxy.js` — on the platform network), and a
group-mount grant via `DOCKER_GID` (compose:672, "adding that GID grants the
non-root" access). Consequence for packaging: **a fresh install only becomes a
working platform if this sidecar + daemon access + the image-build context all
come up together** — they do, provided the compose build itself succeeds (see
`INSTALLER_AUDIT.md` blockers).

## 2. The deployment pipeline (one push, end to end)

1. **Trigger** — GitHub webhook (auto-deploy on the watched branch), manual
   `POST /projects/:id/deployments` / `fidscript deployments create`, or
   GitHub's delivery surface (`deployments deliveries` = what the edge saw).
2. **Queue** — a coalescing queue (stuck-cutover hardening 2026-12-11,
   build-concurrency semaphore with a bounded slot-hold watchdog 2026-12-16):
   multiple pushes coalesce to the newest; one hung build can no longer wedge
   the whole queue.
3. **Build plan** — detected per project: `node-buildpack` (Vite/static/Node 20
   → `npm run build` → serve `dist/`) or `dockerfile` (customer's Dockerfile,
   `source.git.dockerfilePath`). Providers: `apps/api/src/modules/deployments/providers/`
   (`node-buildpack.provider.ts`, `dockerfile-build.provider.ts`,
   `docker-build-workspace.service.ts` for source checkout + build).
   **Build-time env pool** (`build_env_vars`, shipped 2026-12-16 round 11) is
   inlined into the build (Vite `VITE_*`); the **runtime pool** is injected as
   container env at run time; each deployment row records which key *names*
   were used (`deployments get` → "Build env / Runtime env").
4. **Candidate (blue-green)** — the new container starts **unrouted**
   (`fidscript-<slug>-<candidate>`), with its own healthcheck; verify gates run
   (health + optional probes). The running generation keeps serving during
   verification.
5. **Promote** — the promote verb swaps routing (Traefik dynamic routers),
   drains the old container, and holds a retention window for rollback.
   Rollback = re-promote the retained previous generation.
6. **Routing publication** — customer containers are fronted by Traefik via
   the dynamic config the domains module renders/publishes
   (`apps/api/src/modules/domains/services/*`: the "routes renderer" publishes a
   domain's routers; `domain-repair-planner/executor` relink-orphaned routers
   — the soostori.co.ke orphan-router incident is the reason that repair path
   exists, see `domain-checks.service.ts:103`). Router-priority gotcha that is
   load-bearing: first-level `fidscript.com`-zone hosts need `priority: 100`
   (catch-all swallowing otherwise); same-host `/api/v1` forwards need
   `priority: 101`.
7. **Durability** — built app images live in the local registry
   (`fidscript_registry`, registry:2, the **app-runtime** add-on's purpose:
   "a local image registry, so built application images are stored durably and
   can be pulled by any node" — `applications/app-runtime/addon.yml`).
   *Observed nuance* (`PRODUCTION_RECONCILIATION.md` §2): the registry volume
   holds **manifests only — no layer blobs**; images are effectively
   daemon-resident, so a pruned daemon loses them. Retention: the platform's
   6-hour GC (RegistryGcService) trims the registry to the active image set.
   Function handlers are the other durable surface: the `fidscript_functions`
   named volume (`FUNCTIONS_PATH=/data/functions`).

## 3. Domain & TLS model for deployed apps

- **Platform zone** — `PROJECT_SUBDOMAIN_ZONE` (default `fidscript.com`):
  project subdomains `{slug}.<zone>`; the `.deploy.` second generation 308s to
  it. Wildcard cert via `fidscript_acme_wildcard` (lego, DNS-01 through
  Cloudflare).
- **Custom domains** — verified per-domain (MX/SPF/DMARC/TXT), then the routes
  renderer publishes exact-host routers; first-level hosts on the platform zone
  carry `priority: 100` (see §2.6).
- **Email** rides the same domain model: every project auto-integrates its
  verified domain onto Stalwart (EmailAutoIntegrationService) with a platform
  minted default `ek_` key; `mail.`/`imap.`/`smtp.` sub-hosts with
  Let's Encrypt certs.
- Everything is env-driven **except** the residuals documented in
  `EXTERNAL_DEPENDENCIES.md` §"Domain-independence scan" (7 files needing
  hand-edits on a foreign-domain install; Stalwart reached by static IP
  `10.0.8.2` which is a compose literal, not env).

## 4. Health & self-healing

- **Container watchdog** in the API (shipped 2026-12-08): per-container
  health/restart/logs; it auto-restarts faulty customer containers (observed
  doing exactly that in production).
- **Image healthchecks** probe the app over HTTP; known gotcha: the default
  `wget` probe follows the app's 307 redirect to the vendor host and 403s —
  the node-buildpack template ships a redirect-safe probe.
- **Domain repair** re-publishes orphaned routers (a failed build can leave a
  custom domain unrouted forever — the 2026-12-14 soostori.co.ke outage; fixed
  by dropping the `deploymentId` gate + repair planner/executor).

## 5. Packaging implications (feeds ARCHITECTURAL_GAPS.md)

1. The deployment engine is **in the core API**, not an add-on — any
   "core-only" install profile still needs: docker sidecar, daemon access,
   build context (monorepo root!), traefik dynamic dir, ACME. All present in
   the main compose *except* the dashboard build context pointing at a
   dev-machine absolute path (`INSTALLER_AUDIT.md` BLOCKER 1).
2. "Full platform vs core" profiles (§5.4 of the target spec) map cleanly onto
   `installer/features/manifest.yml` (core features `independent: false`,
   add-ons `independent: true` with their own compose files) — the catalog
   structure for a future `fidscript app install/update/remove` already exists;
   the lifecycle manager around it does not.
3. Blue-green + watchdog + domain repair mean the **update path** for the
   platform itself (rebuilding api/dashboard images + `compose up -d` +
   prisma migrate) is where migration-consistency engineering belongs first:
   the same promote/drain/retain vocabulary applies to the platform's own
   containers, and that is what a `fidscript update`/`migrate` command would
   automate.
