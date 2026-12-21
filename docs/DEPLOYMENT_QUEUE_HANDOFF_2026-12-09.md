# Deployment System Overhaul — Full Handoff (2026-12-09)

## 0. Read me first

This is a complete handoff of the FIDScript deployment-system overhaul: queue
semantics (coalesce-to-newest, Vercel-style), per-deployment diagnostics
(reason / stage / durations), crash-safe cutover recovery, and the console +
SDK/CLI surface. The current working tree is **mid-refactor and does not
compile** — do NOT deploy it. Section 3 lists the exact broken spots;
section 4 is the ordered work list with acceptance criteria per step.
Nothing in this doc is a suggestion: it is the plan this work will be
finished against.

Decisions already made (do not re-litigate):
- Queue coalesces to the **newest commit** (A running → B,C,D arrive →
  A finishes → D builds → B,C recorded SUPERSEDED, not Failed/Blocked).
- `BLOCKED` is retired as "waiting for the lane": waiting = `QUEUED`
  (legacy rows backfilled). `BLOCKED` may remain only for a genuine
  restriction (deleted project etc. — in practice those mark FAILED with a
  reason today; fine).
- DB fields + a migration are approved (schema change + `prisma migrate`).
- Cancel semantics: queued deployments can be cancelled; a stuck
  in-flight cutover is finished or failed by the recovery, and the queue
  behind it unblocks automatically.

---

## 1. Root causes (why it looks the way it does)

All verified against the live system on 2026-12-09.

1. **The stuck soostori lane (d90e59a3 "DEPLOYING" 2h+).** The cutover's
   success path (route flip `domain.updateMany` + `routes.sync()` +
   `lastDeployedCommit` + previous-container teardown + `releaseLock`)
   runs **only inside `runDeployment`'s success branch**. The API
   container was recreated mid-cutover (15:41, 16:11 UTC) — the process
   that would have finished it died. `recoverStuckDeployments` at boot
   recovers `PENDING`/`BUILDING` but (at HEAD) not `DEPLOYING`, so the
   row sat in `DEPLOYING` forever, `ProjectSettings.activeDeploymentId`
   kept pointing at it, and every later push parked in `BLOCKED`
   (`resumeBlocked` never ran because nothing settled the lane).
   Live state at handoff time:
   ```
   1259d70d… BLOCKED  (b550bf4 — newest commit)
   2eff6a80… BLOCKED  (12a918f)
   cf981bbb… BLOCKED  (12a918f)
   d90e59a3… DEPLOYING (aefaaf4 — new container healthy, serving)
   de43dd88… SUCCESS  (f970d7b — still what the domains route to)
   ```
2. **`BLOCKED` with no logs / "Still running".** `BLOCKED` rows never
   start a build, so `release.buildLogs` is empty → UI says "The
   platform has no log for this deployment yet." And the slide-over
   hardcodes "Still running" for any non-terminal status. No field
   recorded *why* a row is where it is — `failureReason`, `stage`,
   `triggerSource`, `supersededBy`, `retriedFrom` existed in
   `schema.prisma` (working tree) but had **zero writers** and were not
   exposed by any endpoint.
3. **Missing stage/duration data.** No `startedAt`, no per-stage
   timings. Durations are derived client-side as `completedAt −
   createdAt` (includes queue wait) — misleading. `Release
   .buildDurationMs` exists but no endpoint exposes it.
4. **Queue waker runs only at boot.** `resumeBlocked` is called only by
   startup recovery; there is no wake on settle (success/failure/cancel).
   The `deployments.deployment.blocked-resume` event has **no emitter
   anywhere**.
5. **In-memory concurrency** (`BuildConcurrencyService`) +
   check-then-set lane lock: a restart drops waiters; the lane pointer
   can be left dangling when the process dies mid-cutover (cause 1).

---

## 2. What already exists (use it, don't rebuild it)

### API (`apps/api/src/modules/deployments/`)
- `deployments.controller.ts` — project-scoped routes: `list`, `get
  (GET deployments/:id)`, `getLogs (GET deployments/:id/logs)`, `stop`,
  `restart`, `destroy (DELETE)`, `rollback`, `apply-build-config`,
  `create (POST)`, `detect`, `env-check`, `subdomain-available`,
  `webhooks/deliveries`, `observability/*`. Guards: `ApiKeyOrJwtGuard`,
  `ScopeGuard`, `ProjectMemberGuard`; trigger routes rate-limited by
  `AuthRateLimiter` (30/h/project).
- `services/deployment-crud.service.ts` — `create()` builds the Release
  + Deployment rows, writes `commitSha`/`branch`/`commitMessage`/
  `sourceUrl` (with `?sha=` and `?dockerfile=` query support added
  today), encodes source into `release.sourceUrl`, emits
  `deployments.deployment.created`; `list()`/`get()`/`getLogs()` via
  `formatDeployment` (the ONLY place response shape is assembled —
  extend it, don't add parallel shapes).
- `runner/deployment-state.service.ts` — the worker:
  `handleDeploymentCreated` → `runDeployment` (lane gate → QUEUED →
  build slot → BUILDING → provider build+deploy → onDeploy DEPLOYING →
  success cutover block / `markFailed`). Log lines are captured in
  memory, fanned out as `deployments.deployment.log` events, flushed to
  `release.buildLogs` on a 3 s debounce + final flush. `markFailed`
  appends `[error] <reason>` to the log and releases the lane lock.
- `runner/deployment-rollback.service.ts` — rollback re-deploys the
  previous image (no rebuild), re-points domains, marks old
  ROLLED_BACK. Note: its log lines are captured in a local array and
  **never written to the release** — rollback deployments have empty
  logs. Fix while you're there (append to `release.buildLogs`).
- `services/deployment-routes.service.ts` — rewrites
  `dynamic-deployments.yml` (Traefik file provider) from the DB on
  success/domain change; boot-time `sync()` on application bootstrap.
- `services/github-webhook.service.ts` — push gate with `WebhookDelivery`
  dedup (`accepted|duplicate_delivery|duplicate_commit|superseded|
  branch_mismatch|auto_deploy_off`), `deliveries()` read endpoint.
- `services/observability.service.ts` — container log reads from Loki
  (`observability/logs`, `/system/logs`), used by the detail page.
- `common/project-address.ts` (`resolveProjectAddress`) — the
  full-UUID / slug / ≥8-hex-fragment resolver used by the project
  guards. **Deployment-id routes still do raw `findUnique({id})`** —
  fragments 404 (the "deployments get → 404" report). Needs the same
  treatment for `projects.deployments` (add a small resolver helper;
  fragment rule: hex+dashes, ≥8 chars, exactly one match).
- `runner/docker-command.service.ts` — `containerRunning(name)`,
  `waitForHealth(name, path, port, timeoutMs)` (curls the container IP
  on the shared network; try health path then `/`), `exec/execDocker`.
- `types/deployment-profile.ts` `getProfile(type)` — per project type:
  `requiresRoute`, `requiresHealthCheck`, `healthCheckPath`,
  `defaultPort`, `label`.
- `runner/container-name.ts` `deploymentContainerName(slug, depId)` —
  `fidscript-<slug>-<depId[:8]>`.

### Events (`packages/events/src/index.ts` + `apps/api/src/modules/events/`)
`EventType` union; `EventService.emit(type, projectId, payload, context)`
(local EventEmitter2 + NATS JetStream dual path; the realtime bridge
fanes per-project events out to Socket.IO rooms). Existing deployment
events: `created, queued, building, deploying, succeeded, failed,
stopped, blocked, rolled_back, log`. New ones (e.g. `cancelled`,
`superseded`, `queue-resume`) MUST be added to the union in
`packages/events` AND to the allowlist in
`apps/api/src/modules/events/events.module.ts` — emitting an unlisted
type fails the type check.

### Prisma (`apps/api/prisma/`)
Working tree already has (all in one migration dir, uncommitted):
- `schema.prisma`: `DeploymentStatus += SUPERSEDED, CANCELLED`;
  `Deployment += failureReason, triggerSource, supersededById,
  retriedFromId, stage, stageLog Json? @map("stage_log")`.
- `migrations/20261209000000_deployment_queue_diagnostics/migration.sql`:
  `ALTER TYPE … ADD VALUE IF NOT EXISTS 'SUPERSEDED'/'CANCELLED'`,
  `ADD COLUMN IF NOT EXISTS` for all six fields, and the backfill
  `UPDATE projects.deployments SET status='QUEUED' WHERE
  status='BLOCKED';`. (It previously also had a `stage_changed_at`
  line — already removed; the schema/migration now agree on
  `stage_log JSONB`.)
- The API entrypoint (`installer/docker/api-entrypoint.sh`) runs
  `prisma migrate deploy` at container start unless `SKIP_MIGRATIONS=1`.
  The live DB does **not** have these columns yet (verified:
  `failure_reason` absent from `projects.deployments`, enum missing
  SUPERSEDED/CANCELLED). Running the migration + **regenerating the
  Prisma client** is required before new fields compile.

### Console (`apps/console/src/`)
- `lib/deployments/status.ts` — `toDeployStatus` + `STATUS_LABEL` (no
  SUPERSEDED/CANCELLED yet).
- `components/project/deployment-history-table.tsx` — the list: columns
  Deployment|Status|Source|Duration|Age; row label =
  `release?.version ?? 'A deployment'`; duration = `completedAt −
  createdAt` (misleading); status sub-line only shows env-gate reason.
- `components/deployment/deployment-slide-over.tsx` — the quick preview:
  bare `<pre>` log, hardcoded `'Still running'` when no `completedAt`,
  empty state `'The platform has no log for this deployment yet.'`
  (string at ~L122). One-shot fetch, no poll.
- `components/project/deployment-build-section.tsx` — polls
  `GET /deployments/:id` + `/:id/logs` every 2.5 s until terminal.
- `components/project/build-log-viewer.tsx` — has search, copy
  visible/all, line numbers, tail window (100), follow mode, error-line
  highlight; missing: download, copy-errors-only, wrap toggle,
  virtualization, "jump to latest" is a toggle not a button.
- `components/project/deployment-live-log.tsx` — app stdout via
  `/system/logs?container=…` every 3 s.
- `lib/api/resources.ts` — `getDeployments/getDeployment/getDeploymentLogs`
  (the server-side read layer; `getDeploymentLogs` swallows errors to
  `''` — that's why "no log yet" also masks real fetch failures).
- `app/(project)/projects/[projectId]/deployments/[deploymentId]/
  page.tsx` — detail page: header + "What it is" rows + actions
  (stop/restart/rollback/redeploy/destroy/auto-deploy switch) + domains
  + build log + app log. No timeline, no stats, no diagnostics panel.

### SDK / CLI
`packages/sdk/src/modules/deployments.ts` + `deployments-types.ts`
(`list/get/create/getLogs/stop/restart/rollback/destroy/
webhookDeliveries`; `Deployment` type has no reason/stage/duration/
cutover fields). `apps/cli/src/commands/deployments.ts` (`list/get/
logs -f/create/stop/restart/rollback/destroy/build-config/deploy --
watch --ref/deliveries`). Versions: CLI 1.4.4, SDK 1.0.8.

**Publish gotchas (preserve):** publish with `pnpm publish` (rewrites
`workspace:^` deps) — never `npm publish`; the global CLI installs via
npm against `--registry https://registry.fidscript.com`; install
snippets must always show the registry flag.

---

## 3. Current broken state (stop the bleeding)

`apps/api/src/modules/deployments/runner/deployment-state.service.ts`
is mid-edit:

- `tsc` fails with exactly 2 errors, both at line 292:
  `TS1136 Property assignment expected` / `TS1005 ',' expected` — a
  syntax break inside the new `resumeBlocked` region (inspect
  `findFirst` call around lines 280–300; a previous edit corrupted the
  object literal). Fix the syntax first.
- Referenced-but-not-declared/defined members (grep-verified):
  - `this.cutoverProbe` (L211/217/220) — should be the
    `DockerCommandService` + `PlatformHostnamesService` already in the
    constructor (params `dockerCommand`, `hostnames`). Replace refs:
    `dockerCommand.waitForHealth / dockerCommand.containerRunning /
    hostnames.defaultHost`.
  - `this.completeCutover(deploymentId, projectId, 'platform',
    deploymentUrl)` (L224) — does not exist. Write it: it must run the
    SAME cutover block the success branch runs (domain re-link,
    `routes.sync()`, `lastDeployedCommit`, domain-verification enqueue,
    previous-container teardown, `releaseLock`, stage `complete` in
    `stageLog`, emit `succeeded`). Extract it from `runDeployment`'s
    success branch so both paths share one implementation — that is the
    whole point (a restart can finish what a live build started).
  - `this.enqueueWaiting(deploymentId, projectId, userId, active)`
    (L402) — does not exist. Write it: set `status QUEUED` +
    `stage waiting` + `failureReason = "Waiting for deployment
    <active.id> to finish"` + append to `stageLog` + emit
    `deployments.deployment.queued` with `{ waitingFor: active.id,
    position }`.
  - `this.handleQueueResume` (L88) — the `onModuleInit` subscribes to
    `'deployments.deployment.queue-resume'` but the method doesn't
    exist; `handleBlockedResume` (L234) exists but is now unused. Pick
    ONE name (recommend `handleQueueResume` → `resumeQueue`) and
    implement the other as a thin alias or delete the dead sub.
  - `this.watchdog` / `this.watch()` (L100–110) — `onModuleDestroy`
    and the 5-min watchdog are wired but the `watchdog` field is
    undeclared (add `private watchdog: NodeJS.Timeout | null = null;`)
    and `watch()` is unimplemented. Also the class only `implements
    OnModuleInit` — add `OnModuleDestroy` to the interface list.
  - `@nestjs/schedule` import is present but the package is NOT a
    dependency — remove the import (the plain `setInterval` watchdog is
    the design; that's why the import is wrong).
- `resumeBlocked` still reads `status: 'BLOCKED'` — the migration
  backfills waiting rows to `QUEUED`, so the waker must read
  `status: 'QUEUED'` (and the duplicate-dedup + coalesce logic per
  §4.2 below).
- `deployment-state-supersede.spec.ts` constructs the service with 11
  args; the constructor is now 13 — update the spec call.
- Prisma client is **not** regenerated for the new schema fields (0
  `failureReason` refs in `node_modules/@prisma/client`).

The rest of the repo compiles (the 2 tsc errors above are the only
ones in the API).

---

## 4. Work list (ordered; each item self-contained + testable)

### 4.1 Backend — make the worker whole (compiles, correct semantics)
In `runner/deployment-state.service.ts`:
1. Fix the L292 syntax error; remove the `@nestjs/schedule` import;
   add `OnModuleDestroy` to the class; declare `private watchdog`;
   implement `watch()`: every tick, for each project with a
   non-terminal active pointer (`QUEUED|BUILDING|DEPLOYING`), run the
   same recovery as boot (`DEPLOYING` → `recoverDeployingDeployment`;
   `PENDING/BUILDING` → re-drive via `runDeployment`); then wake the
   queue for every project that has `QUEUED` rows. Idempotent.
2. Implement `completeCutover` by extracting the success-branch cutover
   block out of `runDeployment` (domains re-link + routes.sync +
   lastDeployedCommit + verification enqueue + cleanupPrevious +
   releaseLock + stage record + events). Both the live success path
   and `recoverDeployingDeployment` call it.
3. Implement `enqueueWaiting` (QUEUED + reason + stage + event payload
   with `waitingFor`).
4. `resumeQueue(projectId)` (rename of `resumeBlocked`, reading
   `QUEUED` not `BLOCKED`): coalesce-to-newest —
   - take waiting rows `createdAt desc`; the **newest commit** runs;
   - older waiting rows with a commit already covered by the newest or
     already SUCCESS → `SUPERSEDED` + `supersededBy` + reason
     ("Superseded by commit <newest[:8]> — a newer commit arrived before
     this deployment started");
   - same-commit duplicate of the live commit → `SUPERSEDED` with
     reason "already in production (deployment <id>)";
   - the newest one runs via `runDeployment`; on any settle (success,
     failure, cancel, finalize, recovery) emit
     `deployments.deployment.queue-resume` so the waker re-runs.
5. Wake-on-settle: at the end of `runDeployment`'s success branch and
   in `markFailed`, call `resumeQueue(projectId)` (fire-and-forget,
   catch + log). This replaces "queue only moves at boot".
6. Stage + reason recording everywhere via a small `recordStage`
   helper: append `{stage, at}` to `stageLog`, set `stage`, and set
   `failureReason` on waiting/superseded/failed/cancelled/complete.
   Transitions to record: waiting → building → deploying →
   complete/failed; superseded; cancelled.
7. `markFailed`: also write `failureReason` (the error string) and
   `stage failed` (currently only writes status + appends the log line).
8. Trigger source: `create()` in `deployment-crud.service.ts` sets
   `triggerSource` (`manual` for POST, `git-push` when called from the
   webhook controller — pass it through the event payload or a new
   param; the webhook path calls `crudService.create` today, so add
   `triggerSource` to `CreateDeploymentDto` with default `manual` and
   have the webhook pass `git-push`). Rollback service sets
   `triggerSource='rollback'` and `retriedFromId` on its rows; a
   "retry" (redeploy of a failed deployment) sets
   `triggerSource='retry'` + `retriedFromId`.
9. Rollback logs: `deployment-rollback.service.ts` writes its `onLog`
   lines into the rollback release's `buildLogs` (currently dropped).

Accept: `npx tsc --noEmit` clean; `pnpm test` in apps/api green
(update the supersede spec's constructor call + add specs: coalescing
order, supersede reason, wake-on-settle, watch() re-drives a stuck
DEPLOYING).

### 4.2 Backend — API surface (reasons, cutover read, cancel/finalize, fragments)
- `formatDeployment` (deployment-crud.service.ts) gains: `failureReason,
  triggerSource, stage, stageLog, supersededBy, retriedFrom,
  buildDurationMs` (from release), `startedAt` (first non-waiting
  stage entry's `at`, else null), `queuePosition` (count of QUEUED rows
  older than this one for the project), and on non-terminal rows a
  `cutover` object when `status==='DEPLOYING'`:
  `{ newContainer: {name, running, healthy}, oldStillServing: bool
  (previous SUCCESS container running), waitingMs: now −
  stageLog[deploying].at, verdict: 'progressing' | 'stuck' (stuck when
  waitingMs > health timeout + margin) }`. Probe via
  `DockerCommandService` (same methods the recovery uses).
- `GET deployments/:id` + all `:id` routes (get/logs/stop/restart/
  destroy/rollback/cancel/finalize) resolve UUID fragments: add
  `resolveDeploymentAddress(prisma, raw)` next to
  `common/project-address.ts` (same rules: full id, ≥8-hex fragment
  unambiguous, scoped to `projectId`).
- `POST deployments/:id/cancel` — QUEUED rows → `CANCELLED` + reason +
  `queue-resume` emit. DEPLOYING (stuck cutover): probe the new
  container; healthy → run `completeCutover` (finalize), otherwise
  tear down the new container + `CANCELLED` + reason + `queue-resume`
  (old version keeps serving).
- `POST deployments/:id/finalize` — force `completeCutover` when the
  new container is healthy even though the row is stuck in DEPLOYING.
- New EventType entries: `deployments.deployment.cancelled`,
  `deployments.deployment.superseded`,
  `deployments.deployment.queue-resume` (in packages/events union +
  events.module allowlist).

Accept: `GET …/deployments/d90e59a3` (12-char fragment) 200; stuck
row's cutover object shows verdict; cancel on a queued row flips it to
cancelled and the queue drains to the newest commit.

### 4.3 Migrate + unstick the live lane
1. `prisma migrate deploy` (via API boot or direct `pnpm exec prisma
   migrate deploy` against `postgres://fidscript:…@postgres:5432/fidscript`
   — the compose entrypoint does it automatically on rebuild; `SKIP_MIGRATIONS`
   is not set).
2. `pnpm exec prisma generate` (new fields become client-visible).
3. Rebuild/redeploy the API (see §7 topology). On boot:
   `recoverStuckDeployments` recovers `d90e59a3` (DEPLOYING) → probes
   its container (healthy, serving routes) → `completeCutover` flips
   the domains to it, tears down the de43dd88 container, releases the
   lane; then `resumeQueue` runs the newest BLOCKED-now-QUEUED commit
   (1259d70d, b550bf4), superseding the 12a918f duplicates. Verify:
   soostori.co.ke answers the new container; `deployments list` shows
   no permanent BLOCKED rows; superseded rows carry reasons.

### 4.4 Console — status vocabulary + list + slide-over
- `lib/deployments/status.ts`: add `superseded` / `cancelled` mapping +
  labels (amber "Superseded", grey "Cancelled"); keep `blocked`
  mapping for legacy reads.
- `deployment-history-table.tsx`: row label = commit message (first
  line) with fallback `sha[:8]`/version; add Trigger column or
  sub-badge (Git push / Manual / Retry / Rollback); Duration column
  shows build time when terminal (`buildDurationMs`) and queue wait
  otherwise; Status cell gains the real reason sub-line
  (`failureReason` — "Waiting for deployment X to finish", "Superseded
  by abc1234", "Environment not ready (n)"…); QUEUED rows show
  position ("2 in queue").
- `deployment-slide-over.tsx`: replace the bare `<pre>` with the build
  log viewer; poll every 2.5 s while non-terminal (like the detail
  page); replace "Still running" with stage-aware text
  ("Waiting in queue · position 2", "Building · 40 s", "Cutover · 2
  min" from `stageLog`); empty state says whether the build hasn't
  started yet or genuinely has no log.

### 4.5 Console — detail page: timeline + stats + diagnostics + cutover
In `deployments/[deploymentId]/page.tsx`:
- **Execution timeline** from `stageLog` (waiting → building →
  deploying → complete/failed): each entry shows start/end/duration +
  status colour; in-flight rows show elapsed; a superseded/cancelled
  row stops its timeline at that event with the reason.
- **Statistics grid** (only from persisted data; "—" with explanation
  when unavailable): queue wait (first building − created), build time
  (`buildDurationMs`), deploy/rollout time (cutover start → complete),
  total, warnings/errors counts (from `envValidation` + log scan),
  log line count.
- **Deployment Activity & Diagnostics panel**: trigger, why it waited
  (reason string), what was ahead (`waitingFor`), outcome + reason,
  "what happens next" (e.g. "Superseded — commit <newer> will ship
  instead").
- **Cutover panel** (when `status=deploying` or stuck): new container
  up/healthy, old still serving, how long in cutover, verdict
  progressing/stuck + **Cancel** / **Finalize cutover** actions.
- **Retry** action on FAILED rows (calls create with
  `triggerSource=retry`, pre-filled from the failed release).
- Log viewer upgrades in `build-log-viewer.tsx`: download `.txt`
  (full log from the API, not the rendered window), copy-errors-only,
  wrap toggle, "jump to latest" button (separate from follow toggle),
  virtualize rendering above ~2000 lines, success = collapsed summary
  (build duration + key markers) with "expand full log", failure =
  error block highlighted at top + "jump to error" + surrounding
  context. Never truncate stored logs — presentation only.

### 4.6 SDK + CLI
- `deployments-types.ts`: extend `Deployment` with
  `failureReason?, triggerSource?, stage?, stageLog?, supersededBy?,
  retriedFrom?, startedAt?, buildDurationMs?, queuePosition?, cutover?`.
- `deployments.ts`: add `cancel(projectId, id)`, `finalize(projectId,
  id)`; `getLogs` unchanged (full blob; follow stays client-side
  polling).
- `apps/cli/src/commands/deployments.ts`: `cancel <id>`,
  `finalize <id>`; list/get print reason + stage + cutover verdict;
  fragment ids work end-to-end. Bump **CLI 1.4.5 / SDK 1.0.9**.

### 4.7 E2E (run live against the platform, per the requirements doc)
- A→B→C→D storm on a scratch project: D builds after A finishes;
  B,C `SUPERSEDED` with reasons; re-sent webhook creates no duplicate
  (`WebhookDelivery` dedup + newest-commit rule); worker restart
  (recreate the API container mid-build) → queue recovers and the
  newest commit still ships; failed build → error + full log
  copy/download; stuck cutover → `finalize` completes it, queue
  unblocks. Verify the console shows all of it without refresh
  (polling), and the soostori lane is fully drained with every row
  explained.

---

## 5. Data-model contract (what the UI/CLI may rely on)

`Deployment` (schema `projects.deployments`):
- `status` ∈ PENDING, QUEUED, BUILDING, DEPLOYING, SUCCESS, FAILED,
  STOPPED, BLOCKED(legacy), ROLLED_BACK, **SUPERSEDED, CANCELLED**
- `stage` ∈ waiting|building|deploying|complete|failed|superseded|
  cancelled (last one reached)
- `stageLog: [{stage, at: ISOString}]` — append-only, the timeline
- `failureReason` — human reason for waiting/superseded/cancelled/
  failed (never invented; when unknown: "diagnostic information
  unavailable")
- `triggerSource` ∈ git-push|manual|retry|rollback
- `supersededBy` / `retriedFrom` — deployment ids
- durations: queue wait = stageLog[building].at − created; build =
  `release.buildDurationMs`; cutover = stageLog[complete|failed].at −
  stageLog[deploying].at; total = last stageLog − created

## 6. Status/reason wording (from the requirements)

| situation | status | shown reason |
|---|---|---|
| lane busy | QUEUED | "Waiting for deployment <id8> to finish" (+ position) |
| newer commit arrived | SUPERSEDED | "Superseded — a newer commit (<sha8>) will ship instead" |
| env var missing | FAILED | "Environment not ready — <missing var> is required" (from gate) |
| build cmd failed | FAILED | "Build failed — <command> exited with code <n>" |
| health check fail | FAILED | "Health check failed after <t>s — container <name>" |
| cutover stuck | DEPLOYING | cutover panel: verdict stuck + Cancel/Finalize |
| deleted project | FAILED | "The project was deleted before this build could run" |
| duplicate webhook | (no row) | delivery log: duplicate_delivery |
| **Blue-green: candidate verified, owner chose manual promote** | DEPLOYING · stage `awaiting-promotion` | "Verified — waiting for your promote. Production still serves the previous version." + **Promote** / **Cancel** |
| **Blue-green: candidate crash-looped / a gate failed** | FAILED · stage `candidate`/`migrating`/`verifying` | "The candidate restart looped N times…" / "Expand-phase migration failed…" / "Smoke test failed…" — production untouched |
| **Blue-green: version broke in production, auto-rollback** | FAILED · stage `rolled-back` | "Automatic rollback: 5xx share X% (≥ Y%) over N requests" / "…the live host stopped answering" / "…the container restarted after promotion" |
| **Blue-green: host under resource pressure** | QUEUED · stage `waiting` | "Host resource pressure: free memory <n>MB below the <need>MB container + margin — held, the queue's own tick retries" |
| **Predecessor drained, kept for the rollback window** | SUCCESS · stage `retired` | the row carries `retiredAt`; the stopped container + image survive until the project's window expires |

## 7. Build / deploy topology (PRESERVE)

- API image builds from **`/opt/fidscript-deploy`** (sync API edits
  there: `rsync`/`cp` the changed files), console from the
  **`/home` checkout**. `docker compose -f installer/docker/
  docker-compose.yml build api && up -d api` (same for dashboard).
- Entry auto-runs `prisma migrate deploy` + seed; env in
  `installer/docker/.env`; Stalwart creds there; JWT in
  `/run/secrets/jwt_secret`; psql via `fidscript_postgres` as user
  `fidscript` (`POSTGRES_PASSWORD` readable from the api container's
  env).
- Publish: `pnpm publish` (never npm), CLI installs need
  `--registry https://registry.fidscript.com`.

## 8. Open items / out of scope this pass
- Per-environment queues (prod/preview) — schema has no environment
  axis yet; "coalesce" applies per project's single production lane.
- True streaming logs (SSE/socket) — the events fan-out
  (`deployments.deployment.log`) already exists via the realtime
  bridge; wiring it in the console is optional, polling is the
  fallback and is already what the detail page does.
- Retries keep the original execution's log (new release per retry,
  never overwrite — enforced by the rollback/retry pattern: each
  retry creates its own release row).
