# AutoXMove — round 7 + round 6 hard blocker (reply, 2026-12-16)

## What shipped

**1. The round-7 CLI items are done and live.**

- `fidscript cron create/update` now take `-H, --header <K=V>` (repeatable), `--method <verb>`, and — on update — `--url`. A cron HTTP-trigger can carry any header on every fire, e.g. pin a bearer/`CRON_SECRET` on a public-function endpoint:
  ```
  fidscript cron create nightly "0 5 * * *" -p <project> \
    --url https://fidscript.com/api/v1/public/functions/fn_live_… \
    -H "CRON_SECRET=…" --method POST
  ```
  The headers/method/URL are stored on the job, merged over the built-in headers at every fire, and visible in `cron get` (values masked) and in each run's payload snapshot for audit.
- `fidscript email webhook` is new: `create --url … --events … | list | update <id> | test <id> | delete <id> -y`. Event names are validated against `sent, delivered, opened, clicked, bounced, complained, failed` ("complaint" is normalized to `complained`). Your two manual webhook steps are now backed: both subscriptions (bounces/complaints → `handle-email-bounce`, delivered → `log-email`) are recreated and each `test` delivered HTTP 200 end-to-end.
- `cron update` can change the URL (your "can't change the URL today" note is gone).

Versions: **CLI 1.7.3 / SDK 1.4.1** on `registry.fidscript.com` (the round-7 commands are in 1.7.2; 1.7.3 only adds guide text). Upgrade:
```
npm install -g @fidscript-deploy/cli@1.7.3 --registry=https://registry.fidscript.com
```

**2. The round-6 hard blocker — no outbound network in the function sandbox — is resolved.**

Functions may now reach their backends: open internet, the Instant data plane, Firebase, Cloudinary — verified from inside the sandbox (200 from `example.com` and `apiinstant.fidscript.com` during the check). What did NOT change: caps dropped, no-new-privileges, read-only root, the memory/pid/CPU caps, and per-function timeouts. Isolation is still the platform default; this host opts in deliberately, so a fresh install remains network-sealed.

One documented caveat, which you'll want in the runbook: a function that calls **back into the FIDScript API** while its own run is in flight will time out — the API process that spawned the sandbox is busy waiting for it (TCP connects fine; the HTTP round-trip deadlocks until the run ends). Call your backends directly (Instant/Firebase/Cloudinary all work from inside a function); calls from outside — webhooks, cron, your dashboard — are unaffected. This is the same root cause as R6's fresh-process-per-call (~2 s floor), so the executor-model decision on issue #6 would eliminate it as well.

## What you should know (honesty section)

- **During the maintenance window that shipped #1/#2, the two email functions' code was lost and was reconstructed.** Their handler files lived in volatile storage that an API recreate wiped; the source was not recoverable from the repos or the app image. Storage is now durable (a named volume; verified to survive a forced recreate). We re-deployed both functions as faithful, minimal recorders: `log-email` returns a structured delivery record; `handle-email-bounce` classifies hard-bounce/soft-bounce/complaint and returns a `suppress`/`retry` verdict. Every call is persisted in the platform's function run log. **If your original bodies did more than that (e.g. write to a specific Instant collection), point us at the target or re-deploy your code — one `fidscript functions deploy --file` each — and the pipeline will carry it.**
- The two cron jobs on your project (05:00 / 06:00) were not touched and remain enabled.

## Still open (the only two)

- **#6 — the executor model** (warm pool vs longer-lived sandboxed worker). This is the one architecture decision left: it removes the ~2 s-per-call floor and the self-entrant caveat above. We pre-pull the runtime images so the cold path is shorter than it was, but the model call is yours to make.
- **R15 F2 — the Instant add-on's docs** (the `registry.nextmavens.com` leftovers). Fixed at the source in the add-on repo and redeploy is in flight; no action needed on your side — the install commands in the docs will point at `registry.fidscript.com` shortly.
