# Soostori — FIDScript Instant data plane: accurate server-side state
**Date:** 2026-12-08 · **From:** the platform team · **To:** the Soostori app / instantself team
**Purpose:** correct the working assumptions behind the outage report and give you the exact,
verified server-side values so you can fix the app on your side. Every value below was read
from the live platform today.

---

## 1. The core assumption was wrong

The report assumed the **FIDScript data plane "had its API surface change or go down
platform-wide"** and that "the platform API it's built for is gone."

That is not what happened. The Instant data plane (`self-hosting-server-1`) was **up and
healthy the entire time**. The failure was at the **platform's edge router (Traefik)**, which
was mis-routing `apiinstant.fidscript.com` (and siblings) to a *different* backend that has no
`/admin/query` or `/dash/me` routes — so every call answered `404 "Cannot POST /admin/query"`.
A 404 of that shape means "the request reached a backend that does not know this route," not
"the route was removed from the platform."

This has been fixed on the platform side (2026-12-08). The data plane is now reachable on the
correct hostnames. Nothing in your app's data layer was the cause.

Two secondary points from the report, also clarified:

- **"All three hosts resolve to the same IP"** — expected. The platform fronts all product
  hostnames on one edge IP (Cloudflare). Same IP ≠ same service ≠ a broken surface.
- **"logged into FIDScript as Platform Admin, so this is your platform account's data plane"** —
  correct that it is the platform's plane; it is the *same* shared plane all deployed apps use.

---

## 2. Verified server-side values (read from the running platform, 2026-12-08)

**Your Instant app (Soostori):**

| Field | Value |
|---|---|
| `INSTANT_APP_ID` | `487be5c5-7615-4bbd-b3b7-3aa97154ca99` |
| App status | **ACTIVE** (provisioned 2026-11-17) |

**The URIs the running Soostori deployment actually carries** (from the live container's env,
the source of truth for what your app should point at):

| Env var | Value |
|---|---|
| `INSTANT_API_URI` | `https://apiinstant.fidscript.com` |
| `INSTANT_WS_URI` | `wss://apiinstant.fidscript.com/runtime/session` |
| `INSTANT_STORAGE_URI` | `https://apiinstant.fidscript.com` |
| `INSTANT_DASH_URI` | `https://instant.fidscript.com` |
| `INSTANT_APP_ID` | `487be5c5-7615-4bbd-b3b7-3aa97154ca99` |

> **Key correction:** the live hostnames are **`apiinstant.fidscript.com` /
> `instant.fidscript.com`** (first-level `.fidscript.com`), **not**
> `*.deploy.fidscript.com`. The `.deploy.` hostnames are a retired legacy generation and 404 at
> the edge. If instantself 2.5.1 or the app was ever built/configured against a `.deploy.` host,
> that alone reproduces the exact 404s in the report. **Point everything at the
> `*.fidscript.com` hostnames above.**

**Live endpoint behavior, verified today against the data plane:**

| Call | Result | Meaning |
|---|---|---|
| `POST https://apiinstant.fidscript.com/admin/query` with a valid body | **200** | healthy — this is the sign-in InstaQL path |
| `POST .../admin/query` **missing** `app-id` / `headers` / `query` | **400 `param-missing`** | **healthy** — the plane is up; the body just lacked a required field |
| `GET https://apiinstant.fidscript.com/api/dash/me` | **200** | healthy — what instantself calls |
| `POST https://realtime.fidscript.com/…` | **200** | healthy |
| `fidscript instant status -p <soostori id>` | **App ACTIVE** | the platform CLI can now read your Instant app |

**How to read the two statuses that confused the report:**

- A **`400 param-missing`** from `/admin/query` is the data plane *answering correctly* and
  telling you the request body is incomplete. It is **not** an outage.
- A **`404 "Cannot POST /admin/query"`** means the request hit a backend that has no such
  route — i.e. the wrong hostname (a retired `.deploy.` host) or, previously, the edge
  mis-routing. It is no longer what the correct hostnames return.

---

## 3. What to fix on the app side

1. **Confirm the target hostnames.** The app and `instantself` CLI 2.5.1 must use
   `https://apiinstant.fidscript.com` (and `https://instant.fidscript.com` for the dashboard).
   Grep the app and the CLI config for any `.deploy.` host and replace it. If the target host is
   baked into a build, **rebuild / redeploy** so the running app carries the live value.
2. **Check the sign-in InstaQL body shape.** The call must send
   `{ "app-id": "487be5c5-7615-4bbd-b3b7-3aa97154ca99", "headers": { … }, "query": "… " }`.
   If `app-id` / `headers` / `query` are absent you will get `400 param-missing` — add them.
3. **Use the app's own auth token, not the admin token.** The platform deliberately does not
   ship `INSTANT_ADMIN_TOKEN` to the app; a deployed application authenticates with its own
   user token and Instant enforces its permission rules. (Your container does carry the admin
   token separately — that is the platform's credential and is not what the app should use for
   sign-in.)
4. **Re-run the failing calls against the correct host and report the real status.** After steps
   1–2, sign-in's `/admin/query` and instantself's `/api/dash/me` return **200**. If you still
   see `404 "Cannot POST …"`, the request is going to the wrong hostname — that is the signal
   to re-check step 1, not the platform.

---

## 4. On "add a backend not dependent on InstantDB"

- **Your scoping is sound and agreed in principle.** A local, owned auth store (SQLite in the
  web deploy) holding the auth-critical rows (persons + password hash, session rows, the
  identity joins `resolveIdentity` needs) would keep sign-in / session-renew / the 5-state
  subscription gate working even if the data plane is genuinely down. The business-data plane
  staying offline-first is correct — you do **not** need to move the whole DB.
- **But the premise no longer holds:** that hardening is for a *genuine upstream data-plane
  outage*. This incident was **not** that — the plane was up; the edge mis-routed it, and that
  is fixed. So treat the SQLite mirror as optional resilience, not as a workaround for a
  broken dependency. Nothing on the platform is currently broken that the mirror would fix.
- Your caveat stands: while the platform *were* down, the mirror would start empty and must
  seed on first contact (or ship pre-seeded from a backup of the auth-critical rows). That is
  a client-side decision.

## 5. Platform notes (context for your "logs out after a few days")

- The refresh-token work you have in flight (90-day sliding refresh token, self-contained
  refresh route, silent desktop fallback) is the correct fix for the 24-hour access lapse and is
  **independent** of this outage.
- The platform now runs a **container watchdog + self-heal** and a per-project **request/log
  observability surface** (failed requests with method/status/path/duration, and each app's
  container logs), reachable from the console (Deployments → Traffic & Logs) and the CLI
  (`fidscript observability requests | failures | logs | containers`), so if this class of
  problem recurs you can see it server-side rather than inferring it.
