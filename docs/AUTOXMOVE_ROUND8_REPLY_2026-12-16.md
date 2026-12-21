# AutoXMove — round 8 (E1–E4 + F2), 2026-12-16

Reply to your updated runbook. Short version: **E1 and E2 are fixed and live, E3 was a local script issue (details below), E4 has a concrete option on the table, and F2 (the docs registry leftovers) ships with the add-on docs rebuild.**

## E1 — CORS preflight (FIXED)

Root cause: the platform-wide CORS middleware was supposed to step aside on `/api/v1/public/functions/*` so each function's own `publicCors` allow-list owns that path — but the step-aside check was built from a prefix string without its leading slash, so it never matched. The global middleware answered your preflights with its (wrong) header set, and since your browser origin isn't in the platform's `CORS_ORIGIN`, no `Access-Control-Allow-Origin` came out on OPTIONS while the actual POST (answered by the function route itself) did.

Fixed at the source, deployed, re-measured from here: the OPTIONS preflight now carries `Access-Control-Allow-Origin: <your origin>`, `Access-Control-Allow-Credentials: true`, `Access-Control-Allow-Methods: POST, OPTIONS`, the requested headers, and a 24h `Max-Age` — i.e. a credentialed browser POST from your app to a public function route now passes. No change on your side; just retry the flow that was blocked.

## E2 — email CLI on your login key (FIXED)

Your login key hit "API key does not have access to this project" on `email webhook` / `email templates` because the email routes only admitted the project's own `ek_`/`fpk_` keys. The email controllers now share one access policy: an account key (fsk_) whose **owner is a member of the project** (what the member guard already proves) reaches the project's email surface when the key is unrestricted or carries an email scope (`email:send` / `email:read` / `email:write`). Your device-link login keys are unrestricted, so `fidscript email webhook …` and `fidscript email templates …` now work on them — no dashboard round-trip needed. `ek_` keys keep their project-bound behaviour unchanged.

## E3 — `functions logs` / `functions invoke` 500 (not a platform bug)

We re-ran both today: `GET …/functions/:id/logs` → 200, `POST …/functions/:id/invoke` → 201, on the same project. The 500s in our logs from your 13:19–13:20 UTC test window were **unique-constraint collisions on `(project_id, name)` in `functions create`** — your `deploy.mjs` re-ran the create step for functions that already existed (from the earlier deploy + the two cron recreations that day). The one-line script fix: make the create step tolerant (list first, create only when missing) or pass a fresh name. If you still see a 500 on a specific function after that, send us the function name + timestamp and we'll pull the stack.

## E4 — in-function email send (your call, two options)

`send-email` calls the FIDScript Email REST API from inside its own run → the documented self-entrant deadlock (the API process that spawned the sandbox is waiting for the sandbox; it cannot answer the call until the run ends). Two ways out:

1. **In-process email bridge (small, shippable now):** extend the return contract so a handler can say `return { email: { to, subject, text | html, from? } }`; after the handler succeeds, the runner delivers that email **inside the API process** (no sandbox network, no self-call). One function, one field, no data-plane changes. Your `send-email` would swap its REST call for this field and work immediately.
2. **The #6 executor model (strategic):** a longer-lived executor outside the API process removes the self-entrant case for *all* backends (not just email) and also kills the ~2 s/call floor.

We'll ship option 1 on your go-ahead — it unblocks transactional email today without waiting on the architecture decision; option 2 then subsumes it.

## F2 — Instant docs registry leftovers (shipping)

All `registry.nextmavens.com` commands in the add-on's docs (154 source occurrences, including the bundled docs your install one-liners come from) now point at `registry.fidscript.com`, which serves `@fidscript/instant-cli` and `@fidscript/instant-mcp` (verified 200 on the live registry). The docs image rebuild is in flight on the platform host; no action needed on your side — the commands will be correct on `instant.fidscript.com/docs` when it lands.

## Housekeeping note (from your doc, platform side)

The npm one-liner failing on your machine is a local `~/.npmrc` scope routing `@fidscript-deploy/*` at the old `registry.deploy.fidscript.com` host (no cert, R12-retired). The workaround you found (a `--userconfig` with the correct scope line) is the right one; a one-time cleanup is:

```
npm config delete @fidscript-deploy:registry   # or fix the line to https://registry.fidscript.com
```

---

**Open after this round:** E4 option 1 (your go-ahead) and #6 (executor-model decision). Everything else in your runbook — data layer, auth, uploads, cron with `CRON_SECRET`, egress — is confirmed working from your own measurements, which is the point of the round-7/8 work.
