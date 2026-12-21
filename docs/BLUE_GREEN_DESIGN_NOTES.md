# Blue-Green Deployment — Design Notes (2026-12-14)

## Why

A new version must be able to reach production **without the running version
going offline**. Building and verifying a candidate never stops the current
production container; only a deliberate, atomic flip moves traffic, and the
old version is kept — drained, not removed — for a fast rollback.

## The question that settled the design

> Are customer apps individual Docker containers managed by the engine, or
> Docker Compose projects?

**Individual Docker containers, managed directly by the deployment engine via
the `docker` CLI — not Compose.** Compose is used only for the platform's own
infrastructure (postgres, traefik, redis, api, …), installed once. Customer
apps are never Compose services. The `dockerode` dependency in `package.json`
is dead code.

This is the ideal substrate for blue-green: a candidate is just a **second
container on the shared internal network**, invisible to the edge until the
flip. No host-port collision (nothing is published to the host), no Compose
project to re-create.

## Lifecycle

```
BLUE (production)   RUNNING   version 1 · 100% traffic
      │
      ├─ build isolated candidate ────────────────────────────────┐
      ▼                                                            │
GREEN (candidate)   BUILDING    image built, container started    │
      │                    UNROUTED — no router on the host       │
      ▼                                                            │
GREEN               VERIFYING   crash-loop · expand · readiness   │
      │                     · smoke test                          │
      ▼                                                            │
GREEN               READY       verified (auto) or                 │
      │                     awaiting-promotion (manual hold)       │
      ▼                                                            │
TRAFFIC SWITCH      ATOMIC      one file-provider write: the       │
      │                     router's target flips to the candidate; │
      │                     priority 100 beats the old container   │
      ▼                     and the catch-all                      │
GREEN (new prod)    LIVE        version 2 · 100% traffic          │
      │                     version 1 DRAINED + retained           │
      ▼                                                            │
ROLLBACK WINDOW     docker start of the stopped v1 (fast path),    │
                    or stored-image redeploy (slow path)
```

The user experiences a normal deployment, not a shutdown.

## Component → code map

| Responsibility | Where |
|---|---|
| Deployment controller (state machine, lane, queue) | `runner/deployment-state.service.ts` |
| Build engine (buildpack / Dockerfile, immutable per-release tag) | `providers/*`, `runner/build-runner.service.ts` |
| **Candidate (unrouted, gated)** | `runner/docker-build-args.service.ts` (`exposeRoute`, `role`), `runner/docker-run.service.ts` (hooks), `runner/deployment-verification.service.ts` |
| **Readiness & verification gate** | `runner/deployment-verification.service.ts` (crash-loop, expand `migrateCommand`, readiness, `verifyCommand`) |
| **Traffic promotion** | `runner/deployment-promotion.service.ts` (`drainPredecessor`), `services/deployment-routes.service.ts` (`priority:100` router flip) |
| **Rollback + retention** | `runner/deployment-rollback.service.ts` (stored image), `runner/deployment-promotion.service.ts` (`retentionWindows`), `runner/docker-lifecycle.service.ts` (`drain`, `removeRetired`) |
| **Post-promotion watch + auto-rollback** | `runner/deployment-monitor.service.ts` |
| **Resource reservation** | `runner/deployment-resource-guard.service.ts` |
| Deployment history (builds, promotions, failures, rollbacks) | Prisma `Deployment` / `Release` / `DeploymentIdentity` |
| Project-level strategy | `BuildConfig.strategy` (+ blue-green gates), surfaced in the console `strategy-card.tsx` |

## What makes it actually work

**Isolated candidate.** Started with `exposeRoute: false` → no `traefik.enable`,
no router label. Because the Docker provider runs `exposedByDefault: false`, an
unlabelled container is simply invisible to the edge: it runs next to
production on the same host with **no second router** on the host, so there is
no tie-break flap. It carries `fidscript.role=candidate`.

**Atomic traffic switch.** The flip is a single atomic rewrite of
`dynamic-deployments.yml` (tmp + rename, `watch: true`), re-pointing the host's
router at the candidate's container. The file router carries `priority: 100`,
so it deterministically wins over the drained predecessor's still-present
Docker-label router and the platform's `HostRegexp` catch-all during the brief
overlap — a tie at priority 0 is exactly the flap blue-green exists to remove.

**Graceful drain, not a hard cut.** The predecessor is `docker stop -t
{drainSeconds}` (in-flight connections finish) and is **stopped, not removed**,
then pinned by `Deployment.retiredAt`. Inside the project's
`rollbackWindowMinutes`, rollback is `docker start` of that stopped container
(fast path). A container can't be re-labelled after creation (`docker update`
has no `--label` flag), so retention is enforced by the **database**, not a
label: the GC's blanket prune is given an `until` that never crosses the
oldest still-retained retirement.

**Verification, not "Docker says healthy".** The gate (`candidateGates` hooks
around the runner's health wait): (1) crash-loop check — restarts ≥ 3 block;
(2) **expand phase** `migrateCommand` runs in the candidate *before* readiness,
against the shared DB (add, never drop); (3) readiness via the existing
`waitForHealth`; (4) optional smoke `verifyCommand`. A failing gate throws, the
caller tears the candidate down, and **production is untouched**.

**Automatic rollback.** After a blue-green cutover the monitor arms and, for
the project's `verificationWindowSeconds`, reads three signals — live-host
availability (probed from the edge), the 5xx share of the edge's own request
log (minimum-sample guarded), and the container's restart/OOM state. A breach
with `autoRollback` on triggers the rollback: fast path when the drained
predecessor is still inside its window, stored-image redeploy otherwise. The
bad version is stopped (logs kept), and the **reason** is on the timeline
(`rolled-back` stage + `failureReason`).

**Resource reservation.** Before a blue-green candidate starts, the guard reads
the host's real free memory (`/proc/meminfo` MemAvailable) and load average
against the container's ceiling + a margin. `resourceGuard: 'wait'` holds the
row in the queue (the 5-min tick retries when the host recovers); `'fail'`
records the deployment failed, naming the pressure. A build is never wasted on
a host that cannot carry the double-run.

**Hostname hand-back on a non-success settle.** An attached domain is pointed
at the new deployment at *creation* time, so a cutover can move the names
atomically on success. The routes renderer publishes a custom domain's router
only for the domains linked to the newest **SUCCESS** — so every terminal
state that is not a success must give the names back, or the custom domain is
left unrouted while the running version's internal host is the only name that
survives. This bit the platform for real on 2026-12-14: a build failed with
a customer's domain still pointing at the dead deployment, the next routes
sync dropped the domain's router, and the edge served its default 404 for the
custom hostname for hours while the app itself was fine. The doctrine:
`DeploymentStateService.releaseDomainOwnership` runs on every non-success
settle (`markFailed`, `supersede`, both cancel paths) — the hostnames follow
the newest surviving success (or unlinked, when there is none), and the
routers are republished immediately. A failure can never own a hostname.

**The safety net (2026-12-14 afternoon): detection and self-heal.**
Layer 1 above stops the *cause* — but "never again" is not one fix, it is a
net, so the platform now also *catches* any orphan the cause misses (a
future bug, an API crash mid-transaction, a wiped routes file):

1. **Honest routing truth.** The domain health check probes the customer's
   own hostname and tells the app's 404 apart from the edge's no-match 404
   (Traefik's verbatim `404 page not found` in plain text). The old check
   accepted *any* status under 500 — which is exactly the orphan's
   signature — and that is how a domain 404'd for hours while every health
   row said "healthy".
2. **Auto-repair on detection.** When a check fails on routing, the
   reconciler opens a `routing_failure` incident and the repair queue gets a
   job for it; the worker runs the plan's auto-applicable actions, which now
   include `routing_reconfigured` — re-link the domain to the newest
   surviving SUCCESS and republish the routers (a seam event the deployment
   routes service listens for). The next check resolves the incident. A
   customer domain can be orphaned at worst for one check cycle (~1 min,
   adaptive cadence), and the incident + repair run are recorded, so a
   person sees what happened instead of learning it from the customer.
3. **Host headroom before the build.** The resource guard now runs before
   *every* build (not just blue-green candidates) and plans for the build's
   peak (`DEPLOY_BUILD_PEAK_MB`, default 2048) against free memory **plus
   free swap**. A host riding its swap has no headroom, and that is the
   exact state in which the 05:54 soostori build OOM'd its image export and
   orphaned the domain. `wait` holds the deployment in the queue; `fail`
   records the reason.

## Database migrations — the most important caveat

Two versions share **one database**. A rename (`customer_name` →
`client_name`) breaks the still-running v1 the moment it lands. The doctrine
is **expand-and-contract**, and the engine enforces the safe half:

| stage | action |
|---|---|
| 1. Expand | add columns/tables, never drop (`migrateCommand`, in the candidate, pre-readiness) |
| 2. Deploy | v2 runs against the expanded schema |
| 3. Migrate | backfill data |
| 4. Verify | the candidate's gates |
| 5. Contract | remove obsolete structure in a LATER deploy, after v1 is retired |

Two rules the system bakes in: **migrations never auto-run destructively at
candidate startup**, and **rolling back application code does NOT roll back
database changes** — a rolled-back v1 must tolerate the expanded schema, which
is the whole point of expand-and-contract. The engine blocks the expand step on
its exit code; it does not second-guess what the owner's migration does.

## Deployment strategies (project-level)

`BuildConfig.strategy` is read at deployment time, so a switch changes the
**next** deployment, not one in flight.

- **Blue-green** — verify a side-by-side candidate, flip traffic, drain + keep
  the previous version. Recommended default.
- **Recreate** — today's hard cut: start the new, tear down the old. Kept for
  apps that cannot run concurrent versions (memory-constrained, single
  writer). This is the schema default, so existing projects are untouched
  until their owner opts in.
- **Canary / Rolling** — *deferred, see below.*

## Deferred: canary and rolling

- **Canary** (percentage split) is not expressible on the single Traefik edge:
  the file provider has no weighted/percentage load-balancing across two
  services. The honest approximation is a **staged second hostname**
  (e.g. `canary-<slug>`) with a manual switch — no true %-split. A real
  percentage split needs a Traefik plugin or a second edge host.
- **Rolling** needs a **multi-replica** axis (N containers per project, a
  `servers` list on the edge). The file-provider `loadBalancer.servers` already
  shapes for a list, so it is a future extension, not a rework — but the lane
  model, GC, and resource math all assume one live container per project today.

## The one limitation to state plainly

Blue-green on a single VPS removes **application-replacement** downtime. It does
**not** protect against the VPS itself failing — both versions live on the same
host. True infrastructure high availability needs a second host/zone, which is
out of scope here.

## Config reference (BuildConfig, all defaulted → non-breaking)

| field | default | meaning |
|---|---|---|
| `strategy` | `recreate` | `recreate` \| `blue_green` |
| `migrateCommand` | — | expand phase, candidate, pre-readiness |
| `verifyCommand` | — | smoke test, candidate, post-healthy |
| `autoPromote` | `true` | false = hold at `awaiting-promotion` for a person's button |
| `drainSeconds` | `30` | in-flight grace on the drained predecessor |
| `rollbackWindowMinutes` | `30` | how long the predecessor + image are retained |
| `autoRollback` | `true` | roll back on a post-promotion breach |
| `verificationWindowSeconds` | `600` | the post-promotion watch window |
| `verificationErrorRatePct` | `10` | 5xx share that counts as broken |
| `verificationMinSamples` | `20` | minimum requests before a 5xx verdict may fire |
| `resourceGuard` | `wait` | `wait` (hold + retry) \| `fail` (record the reason) |

## New stages on the deployment timeline

`candidate` · `migrating` · `verifying` · `awaiting-promotion` · `promoting` ·
`complete` · `monitoring` · `verified` · `retired` (predecessor) · `rolled-back`.
The status **enum is unchanged** — blue-green rides on stages + `retiredAt` +
the project's `strategy`, so a queued/failed/superseded row still reads the
same.
