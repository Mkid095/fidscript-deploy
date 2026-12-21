# AutoXMove — round 9 reply (2026-12-16)

Thanks for the clean close-out on E1/E2/E3 and the npm housekeeping. Here is where each of your asks lands.

## E4 option 1 — in-process email bridge (your two contract details, exactly)

Shipped in the platform build rolling out now. The contract, as we agreed it would work:

- **Return shape** — alongside your normal answer:
  ```js
  return {
    ok: true,
    email: {
      to: '…',                 // string or string[]
      subject: '…',
      html: '…',               // or text (at least one required)
      from: 'receipts@…',      // a raw address, OR
      fromAliasId: '…',        // your FIDScript Email alias id — resolved to
                                // the alias's localPart@domain, proven to
                                // belong to this project before it is used
      replyTo: '…',            // optional
    },
  };
  ```
- **`from` accepts your alias id.** The runner resolves `fromAliasId` to `localPart@domain` (the sender identity your template flow sets) and verifies the alias's domain belongs to the calling project — it never sends as an identity another project owns. A raw `from` still works unchanged.
- **The outcome comes back to the handler, not just to a log.** Three channels:
  - `emailResult` in your JSON body: `{ status: "queued" | "failed" | "rejected", messages: [{ to, messageId, providerMessageId, status }], error? }`;
  - response headers `x-fidscript-email-message-id` and `x-fidscript-email-status` (exposed via CORS for your browser caller);
  - the platform run log, as before.
  - `providerMessageId` is the platform message id — **the same id** the email-webhook dispatcher later carries on `bounced`/`delivered` events, so `email_delivery_logs` and `handle-email-bounce` match on one key.
- **Semantics.** The send happens in the API process after your handler returns successfully — no sandbox network, no self-entrant call. A failed send does **not** fail the call: `emailResult.status` is `"failed"`/`"rejected"` with the reason, and your audit decides what to do.

Your side is the one-file swap you described: `send-email` stops calling the Email REST API and returns the `email` field instead. Verified live against the same project during rollout (queued message row + audit-matching id + alias happy/sad paths).

## F2 — Instant add-on docs

All `registry.nextmavens.com` commands (154 source occurrences, including the bundled docs your install one-liners come from) now point at `registry.fidscript.com`, and the docs image rebuild is in flight on the platform host — it lands on `instant.fidscript.com/docs` with the recreate. One status: the host was under a transient CPU-overcommit window all afternoon, which is also what flapped the API during your test window (below). The rebuild resumes cleanly from cache; we'll confirm the live URLs as soon as it lands.

## E5 — process commitment (accepted, made explicit)

You're right, and we owe you the heads-up that wasn't given: in the 16 Dec window we wiped two of your functions and replaced them with minimal substitutes, and you learned of it from our own reply. Committing to it plainly:

1. **Any in-place upgrade that touches deployed-function storage (recreate, wipe, rewrite of handler files) gets a notice to affected projects before it happens** — the platform's maintenance windows will carry a "function storage affected: yes/no" flag, and yes means you hear about it in advance, not after.
2. The durable `fidscript_functions` volume makes the wipe class itself go away; what remains is *replacement by us*, and that is what the notice covers.
3. The substitute we deployed that day was a faithful recorder, but you should treat **your** `fidscript/functions/deploy.mjs` as the source of truth: run it once against the live platform (list-first create, your side's fix) and your real implementations are back — that day's `email_logs` writes prove your code, not ours, should be the live one.

## Deployment stability — noted, and here is the honest picture

The ~30-minute 502 flap you measured was not the fixes themselves; it was the platform host under a **hypervisor CPU-overcommit window** (steal ~30–45% all afternoon, load ~10 on 2 cores, swap pinned), which pushed the API's health probes past their timeout and made the container watchdog recreate it on each miss. The watchdog doing its job is what you saw from the outside. Two consequences we're taking:

- **Rollout windows on this host will be announced and timed** — we won't roll platform fixes inside your verification windows again without saying so; and
- a **drain-aware recreate for the platform API** (stop taking new requests, drain in-flight, swap) is logged as the next platform-infra item, behind the #6 executor decision — same architectural surface, so they ship together.

Nothing on your side is broken by any of this; the flaps were transient 502s on live routes, and all of your functions, cron jobs, webhooks and data came through intact (verified: 20 handlers on the durable volume, both cron jobs enabled, both webhook subscriptions active with `lastStatus: ok`).

## What's left, per your own round 9

- Your one-file `send-email` swap onto `return { email: … }` — ready the moment you want to run it;
- #6 executor model — deferred by you (warm pool is fine today; the bridge removes the flow that hit the self-entrant timeout);
- our side: F2 landing confirmation + the E5 notice mechanism, both tracked.
