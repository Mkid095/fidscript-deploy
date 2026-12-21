# AutoXMove — reply to the round-3 feedback (2026-12-14)

Five items came back from the re-test. All five are answered below; four are
fixed and verified live, one is a one-line action on your side (updating the
CLI), and one part stays open on our side until a decision is made.

---

## R3 · the code cap

Your measurement reads "rejected at ~1048576 bytes, body limit 10 MiB" — and
those two numbers are the same number: **10 MiB is 10,485,760 bytes**. The
"1048576" is that value with one digit dropped. We probed the live platform to
confirm: a function deploy of 9.5 MB goes through, and 10.5 MB is refused.
There is **no 1 MiB cap anywhere in the stack** — we checked the API, every
published CLI version, the SDK, and the edge.

The cap itself was already published (the limits table in the docs, the CLI
guide, and the CLI's own warning when a bundle passes 8 MB). What was missing
is that the *refusal* said nothing — it was the framework's bare
"request entity too large". That is fixed: a deploy that runs past the limit
now answers with the limit named and the way under it —
*"the body limit is 10mb (10485760 bytes)"*, with the minify-or-split
remedy. Your three-library example (~1.6 MB bundled) sits comfortably inside
the cap. If you ever need more than 10 MiB, it is a one-line setting on the
platform (BODY_PARSER_LIMIT), not a rebuild on your side.

## R9 · the runtimes

Confirmed on your side, and it matches what is live: **Node 20 and
Python 3.11** are the documented runtimes, and Deno is no longer listed as
available — the platform does not run it, and the docs now say exactly that,
instead of listing it.

## R10 · the data-plane watchdog

"No down/up events in the log" was a fair read, and it pointed at a real
gap: while the data plane stays healthy, the watchdog emitted nothing at
all, so "watching, all quiet" was indistinguishable from "not watching".
Fixed, and live in the running platform:

- a **boot line** — `Instant data-plane watchdog active: probing … every 60s; auto-restart ON (cooldown 5m)` — so a fresh start of the platform says the watchdog is up;
- a **"still watching" heartbeat every 30 minutes**;
- a **reason line for every restart that is withheld** — auto-restart is off, the container is not visible to the machine, or the cooldown runs until ~N minutes.

The down/up/restarted events themselves are unchanged: they fire on the
transitions, and they are the alert. To confirm it on your side: grep the
platform log for "data-plane watchdog active" after a start, then watch for
the 30-minute heartbeats.

## R13 · the CLI flags

The flags **are in the published CLI** — we pulled the 1.7.1 package off the
registry and checked it: `deployments list -o`, `functions list -o`, and
`deployments detect <gitUrl>` are all there. The test machine is running an
older install, which is why they read as absent.

```
npm i -g @fidscript-deploy/cli@1.7.1 --registry=https://registry.fidscript.com
fidscript --version            # → 1.7.1
fidscript deployments list -o json
fidscript functions list -o json
fidscript deployments detect <gitUrl>
```

(`fidscript update` does the same, if the CLI is already installed.)

## R15 · the registry's token / reset pages

`registry.fidscript.com/-/static/reset-token` was a 404: the platform's edge
routes only the exact paths `/-/static/token` and `/-/static/reset` to the
branded static pages, and everything else on that host fell through to the
package server, which has no such page — so the reset page was unreachable
under the name anyone would guess from the token page, and the 404 read as
"not branded". Fixed: the name is now routed to the FIDScript-branded reset
page. Verified live, all three:

- `https://registry.fidscript.com/-/static/token` → 200, branded
- `https://registry.fidscript.com/-/static/reset` → 200, branded
- `https://registry.fidscript.com/-/static/reset-token` → 200, branded

One part of this item stays open on our side: the 25 commands still pointing
at the old `--registry=https://registry.nextmavens.com` live in the Instant
add-on's **own docs site** — a separate repository. We have not touched it
until its owner is confirmed; it is tracked, not forgotten.

---

**In short:** R3 answered (the cap is 10 MiB, now named on the refusal itself),
R9 confirmed closed, R10 fixed and verifiable in the log, R13 is an update on
your machine, R15's pages are fixed live with one docs-site piece tracked.
