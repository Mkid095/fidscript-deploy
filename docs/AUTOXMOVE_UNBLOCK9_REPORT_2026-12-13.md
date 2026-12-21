# AutoXMove unblock-9 — implementation report (2026-12-13)

The nine blockers from the AutoXMove migration request, and the instruction
follow-up (GitHub link → push-to-deploy), all implemented and live.

## What shipped

### B1/B2/B3 — deploy function code + env vars (CLI 1.5.x)
- `fidscript functions create <n> --env KEY=VAL…` and `deploy` now accept
  `--file` (single handler) and `--dir` (bundled with esbuild into one
  CJS file, node 20 target — no npm:/https:/jsr: imports inside the
  sandbox, which is the reason bundling exists).
- `fidscript env set KEY=VALUE` for project env without touching the console.
- `functions public <nameOrId> [--cors …] | --off` — the B4 blocker:
  public URL `/api/v1/public/functions/<token>`, CORS on the route,
  the caller's Authorization header passed through, platform auth not
  required at the edge.

### D1/D2/D3 — send API with attachments + send-only key
- `POST /email/emails` (Resend-shaped) and `/email/send` accept
  `attachments[]`: filename, base64/utf8/binary content or contentUrl,
  contentType, contentId → inline `cid:` references in the HTML body.
- Caps enforced at the edge: 10 files, 10 MB each, 15 MB total.
- The ek_ send-only key implies email:read/email:write for record ops, so
  a send-only key can still query its own messages.
- CLI: `fidscript email send … --attach file.pdf --attach logo.png:logo`.

### C1/C2 — Instant import + admin-token
- `GET …/instant/admin-token` — reveal the app admin token (owner/admin
  only), shown once, event-recorded.
- `POST …/instant/admin-token/rotate` — atomic replace via Instant's
  `POST /dash/apps/:id/tokens` (delete+insert in one transaction); the
  response carries the new and the old token one time each.
- `GET …/instant/export` — schema + attrs + permission rules, the shape
  of the data plane without its data.
- `POST …/instant/import` — bulk transact steps (Instant's native admin
  vectors: `["update","user","<uuid>",{…},{"upsert":true}]` and siblings),
  batched. A row written by stable id is an upsert, so replaying the same
  file is idempotent — that is the resumption.
- `POST …/instant/count` — one entity's rows, read paged with a limit; a
  full page answers as a floor (`complete: false`), not the whole table.
  The target number an import is checked against.
- CLI: `fidscript instant credentials | rotate-token | export-schema |
  import rows.jsonl [--batch N --pause ms --from-line N] | count <entity>`.
  The import accepts two row shapes — a plain
  `{"entity","id","attrs"}` object (no id → create; with an id → upsert)
  or the native step vector, straight through. A stopped import writes
  `<file>.resume` with the exact next command.

### GitHub link → push auto-deploys (instruction follow-up)
- CLI: `fidscript github status|connect|disconnect|repos|branches` and
  `deployments git-status | auto-deploy on|off | reconnect-webhook`.
- The API's github account routes now accept account keys
  (`ApiKeyOrJwtGuard`) so the terminal can drive them; project keys are
  still barred from connecting an account.
- Docs: `deploy-an-app` gained "Push-to-deploy: link GitHub and stop
  deploying by hand" (the three pieces, the everyday flow); the Git card's
  switch explains both states; the deploy success screen tells the user the
  webhook is registered and pushes ship on their own; `getting-started`
  and the CLI `guide` carry the same instruction.
- Live-verified on the soostori project: account connected, webhook
  #721068783 registered, auto-deploy ON, deliveries show accepted pushes
  building (and the one dropped push carries its reason).

## Versions
- `@fidscript-deploy/cli` **1.5.4** (registry.fidscript.com)
- `@fidscript-deploy/sdk` **1.3.1**
- API image rebuilt from /opt with: functions public access + migration,
  email attachments pipeline, instant admin-token/import/export/count
  (native step vectors + paged count), github account-key routes.

## Open tickets drafted
- **A2** — build-time env vars in the deploy wizard.
- **A6** — monorepo context pruning for detection (large workspaces clone
  fully; prune by the app's path before the plan is made).
- **B3** — `--dir` bundling is shipped via esbuild; remaining piece is
  automatic (no flag) when the entry imports project files.
- **G1** — hybrid Instant + external Postgres architecture decision.

## Live verification (soostori app, 2026-12-13)
- `instant credentials` — the admin token read back, shown once, event recorded.
- `instant export-schema` — the app's 821-attribute schema, refs and
  permission rules came back; this is the far-side blueprint.
- `instant import` — a 2-row file: one id-less row (a create, the data
  plane assigned its id) and one stable-id row (an upsert). Both landed;
  the upsert's second run was a no-op on its row.
- `instant count` — answered 2, then 3 after the replay made the
  id-less row a second copy: **the correction is in the docs now** —
  gives migrated rows their own stable ids (hashed from the source) and
  the whole file is safe to replay end to end; a create without an id has
  no address to replay at.
- All test rows deleted from the app afterward; it is back to its own
  data.

## Incident note (not part of the feature work)
- **2026-12-13 ~12:15 — Instant data plane hang**: `self-hosting-server-1`
  was "Up 12 days" but answering nothing; the platform's health probe read
  it as DOWN. Restarted the container. This is the data plane, not the
  FIDScript API — record it as an observation-phase reliability incident
  (checklist §1–8): the Instant add-on has no watchdog of its own, so a hung
  server is invisible to the container watcher until a health probe notices.
