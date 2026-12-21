# 14-day production observation & validation — FIDScript

Window: **2026-12-13 → 2026-12-27.** Purpose: validate the deployed system under
real operating conditions and collect evidence — not to add features.

## Freeze rules

- No new feature work, no infrastructure changes, **except**: security issues,
  data-loss risks, and genuine reliability incidents.
- No dedicated-IP purchase during the window; decide from the metrics below,
  not from the domain count. A dedicated IP with low legitimate volume can
  perform worse than a healthy shared IP.
- Do not change application restart policies or the container watchdog.

## Baseline corrections recorded (NOT outages)

- **2026-12-13 healthcheck flapping** — `fidscript-fidscript-6d39d5fa-*` showed
  `unhealthy · 0 restarts` because the image healthcheck's `wget -qO-` followed
  the app's 307 redirect to an external host that intermittently 403s the Wget
  UA. Application was fine (restarts=0). Fix applied to the **authoritative**
  node-buildpack template: the probe now reads only the first local HTTP
  status and accepts 2xx/3xx without following redirects
  (`wget -S -O /dev/null -T 5 … | grep -m1 … | grep -qE "^[23]"`).
  Verified: 3+ clean probe cycles, zero restarts, watchdog never fired.
  Recorded as a baseline correction.
- **2026-12-13 pgbouncer SCRAM** — userlist verifier re-synced from
  pg_shadow; crash loop resolved.

## Daily checks (repeat each day; log result)

| # | Check | Command / where | Pass threshold |
|---|-------|-----------------|----------------|
| 1 | API container | `docker ps` | `healthy`, restarts = 0 since deploy |
| 2 | Stalwart MTA | `docker ps` + SMTP probes | STARTTLS on 143/587, TLS on 465 (implicit) |
| 3 | Postgres via pgbouncer | `docker exec fidscript_postgres psql -U fidscript -d fidscript -c 'select 1'` | connects, <1s |
| 4 | Container watchdog | `/system/containers` screen | no restarts of healthy containers; any restart has a logged fault reason |
| 5 | Build lane | `fidscript deployments list` / console | no `DEPLOYING`-stuck rows; cutover completes |
| 6 | Webhook edge | `POST /api/v1/webhooks/github` deliveries read | drops carry a reason; accepted pushes build |
| 7 | Mail queue | `email.messages` by status | no message in `QUEUED`/`SENDING` older than 15 min; no growth in `BOUNCED` |
| 8 | Auth | webmail + console login | JMAP/SSO sessions work; no `501` on submission |

## Weekly checks (day 7 and day 14)

- **Blocklist sweep** — the 5 shared IPs against major lists (SPAMHAUS SBL,
  BARRACUDA, PSBL, UCEPROTECT L2). Any listing: stop, investigate, record;
  do **not** rotate IP in the window.
- **Authentication-Results audit** — pull 5 raw inbound messages from
  different recipient domains; verify `DKIM=pass`, `SPF=pass`, `DMARC=pass`
  in the recipient's `Authentication-Results` (not just our stored copies).
- **DKIM rotation under failure** — dry-run: confirm the rotation service
  fails loud (logs + alert) when DNS write fails; confirm old selector keeps
  signing.
- **DNS deletion safety** — dry-run: removing a mailbox/domain TXT must not
  take down DKIM selectors other mailboxes depend on.
- **Ops accuracy** — spot-check the `/email/ops` read-only endpoint against
  raw Stalwart logs for one day: counts, bounce rates, spam traps.
- **Shared-IP alert thresholds** — confirm the thresholds fire on a staged
  condition (synthetic test), not silently.

## Deliverability pass/fail gates (evaluate at day 14)

| Metric | Target | Source |
|--------|--------|--------|
| DKIM/SPF/DMARC pass rate (recipient-verified) | ≥ 99% of sampled inbounds | Authentication-Results audit |
| Bounce rate (hard) | < 2% of sends | `email.messages` |
| Spam-complaint proxy | no blocklist listing; FBL volume near zero | weekly sweep + FBL webhook |
| Mailbox delivery P95 (submit→delivered) | < 2 min | queue latency |
| API availability | ≥ 99.5% (no restart-loop days) | container history |
| Watchdog false positives | 0 | `/system/containers` |

## Decision points (only after day 14, from the data)

1. **Dedicated IP** — buy only if: sustained high volume on one reputation,
   or a listing traced to a specific IP. Otherwise stay on shared.
2. **Least-privilege submission identity** — isolate outbound SMTP from the
   administrative JMAP credentials **before** external customers open.
   (Already flagged; schedule it.)
3. **MTA-STS** — still deferred; revisit after the window.

## Open tickets drafted (implementation blocked by the freeze)

- A2 — build-time env vars in the deploy wizard
- A6 — monorepo context pruning for detection
- B3 — `fidscript functions deploy --dir` bundling (shipped in CLI 1.5.0 via esbuild)
- G1 — hybrid Instant + external Postgres architecture
