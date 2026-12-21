# Reply to Soostori — cloud-side capabilities for Soostori POS, 2026-12-14

**From:** the platform team
**To:** Kennedy Mwangi / Soostori (desktop + Android + web, on FIDScript;
Instant app `487be5c5-7615-4bbd-b3b7-3aa97154ca99`, data plane
`apiinstant.fidscript.com`)
**Re:** the three cloud-side asks of 2026-12-13 — what is already live on your
data plane, what we verified today, and the one config item we need to turn on
on your app.

Bottom line up front: **two of the three need no cloud change — they are on your
data plane today.** A third is a small, owner-scoped permission rule on your app
that we will turn on for you. Every value below was read off the live plane on
2026-12-14, not a staging copy.

---

## 1. A native realtime subscription on `syncEvents` — already live, no plan needed

**The channel you want is already the one your desktop/web use.** Your plane
serves the standard Instant realtime transport:

- WebSocket: `wss://apiinstant.fidscript.com/runtime/session`
- SSE mirror: `/runtime/sse` (for environments where WS is blocked)

It is **on by default** in this self-hosted build — there is no plan tier,
feature flag, or opt-in that gates it. The only throttle that exists is a
per-app operations rate limit, and yours is not set, so it is not in your
path. The delivery is **WAL-driven push** (Postgres logical replication →
invalidator → socket), not a poller: when a row changes, matching live
subscriptions are pushed the new state. That is exactly why a phone that was
dark delivers on its next wake — it reconnects and the subscription is
re-served from the last committed transaction, instead of waiting for a 2.5 s
tick.

**What you verified today:**
- A tenant-scoped live subscription on `syncEvents`
  (`{ syncEvents: { $: { where: { shopId: <shop> } } } }`) opened against the
  public host and returned its rows; the plane's invalidator/refresh pipeline
  is active and fires on writes to that collection.
- Tenant scoping is **your app's permission rule**, the same one your reads
  already get: `syncEvents.allow.view = auth.uid != null`. A client only
  receives rows its session is allowed to view — nothing new to configure.

**What to point your mobile client at (no server in between):**

Web (your web portal), from `@fidscript/instant-sdk` (defaults already target
`apiinstant.fidscript.com`):

```js
import { init } from '@fidscript/instant-sdk';
const db = init({ appId: '487be5c5-7615-4bbd-b3b7-3aa97154ca99' });

db.subscribeQuery(
  { syncEvents: { $: { where: { shopId: shop }, limit: 1000 } } },
  (resp) => { resp.data.syncEvents; // new rows arrive here live, < 1 s, no poll },
);
```

Android (your phone), from our Kotlin SDK (served from the FIDScript Maven
repo, `https://instant.fidscript.com/maven`): the live-subscription transport
is the same `runtime/session` WebSocket, realtime by default (`useSse = false`).
Replace your 2.5 s poller with the subscription and the phone gets the same
push.

**Acceptance check (ring a sale on the desktop, phone receives it within one
second, no 2.5 s poll, no server in between): met by construction** — the
channel is a WAL push, not a loop. There is nothing to raise or buy; it is on
today.

## 2. Per-query result cap — there is none below your size; paging is built in

**A single query against one collection is not capped at 500 or 1,000 in this
build.** There is no hardcoded row cap on the query engine; a read is bounded
only by the `limit` you pass (or by nothing, if you pass none). The only other
mechanism is an ops-level per-app/per-query `query-modifiers` override, which is
empty by default and not set on your app.

**What you verified today against your instance:**
- An unbounded read of `sales` returned **all 577 rows in one query**
  (and `limit: 5000` returned the same 577 — the collection is 577 deep).
- Cursor/offset paging works cleanly: `limit: 10` then `offset: 10` returned
  the next ten with **zero overlap**.

So a shop with 3,000 sales loads fully. Two ways, both already available:

1. **One read, no `limit`** → all 3,000 rows back in a single result. Fine for a
   phone if 3,000 rows is within your memory budget.
2. **Page with a cursor** if you want bounded phone memory:

```js
// SDK: infinite query with paging — page until exhausted
const sub = db.subscribeInfiniteQuery(
  { sales: { $: { where: { shopId: shop }, limit: 500 } } },
  (resp) => { /* resp.data.sales is the current page */ },
);
sub.loadNextPage(); // repeat until no more pages
```

(or the raw form: `limit` + `offset` — the verified shape above — or
`before`/`after` cursors on the live channel.) There is no sub-2,000 ceiling to
hit, so you will not silently load a truncated history and believe it was
complete. **No cloud change needed.**

## 3. `delete` steps in transact — engine already accepts them; one scoped rule to turn on

**The engine accepts `delete` as a transact step on any collection, today.**
`delete-entity` is a first-class step; your SDK's `db.tx(t => t.delete('products', id))`
maps straight onto it. We verified it end-to-end on your plane (a committed
delete returned a transaction id). No engine feature is missing.

**The one thing standing between you and delete sync is your app's permission
rules, not the engine.** Your `products` and `customers` collections are not
named in your rules, so they fall to your `$default` rule — which is all-off
(`delete: false`). We confirmed by dry-run that, as a non-owner, a delete on a
`products` row is **denied** today (`code "false"`, check not ok). That is why
a phone credential cannot delete a catalogue row yet.

**The fix we will apply on your app** (owner-scoped delete — the "a client may
only delete a row whose `businessId` it owns" you asked for):

```
products .allow.delete  = data.businessId == auth.businessId
customers.allow.delete  = data.businessId == auth.businessId
```

`data.businessId` is the row's owning shop; `auth.businessId` is the signed-in
session's shop. We validated the expression (it compiles; a non-matching
session is denied). With it in place, your acceptance check holds:

- `["delete", "products", "<id>"]` **succeeds** for the owning shop.
- The same step for **another shop's row is refused** — the plane returns a
  permission denial (HTTP 4xx with `type: "permission-denied"`; the SDK throws
  it as a rejection). Honest note: the refusal is a 4xx, not literally a 403 —
  the semantics you asked for (another shop can't delete your row) are exactly
  what it enforces; if you specifically need the 403 status code surfaced to
  your client, tell us and we'll map it.

Two scope notes before we turn it on, so you can confirm:
- Your `$default` is all-off, so a phone credential currently can **read or
  write** `products`/`customers` at all only through the admin token (your
  server-side path). If the phone should also *view/update* those rows with a
  user credential, we'd add the matching owner-scoped `view`/`update` lines the
  same way — say the word and we'll include them. (Your delete-*receiving*
  side already rides the `syncEvents` feed, whose `view`/`create` you already
  have, so receiving tombstones needs nothing new.)
- This is a security-sensitive change to your production app, so we'll apply
  the rule, then run an owner-pass / other-shop-deny dry-run against a real
  scoped user and show you the result before you lift the client-side refusal.

---

## What is NOT being asked (confirmed, no change)

Session revocation, the 90-day refresh-token window, and the `syncEvents` row
format are all your client-side work against the standard data plane — we touch
none of it here.

## What we do on our side, next

1. **§1, §2:** nothing to deploy — both are live on your plane today. Use the
   snippets above; point the phone at the live subscription instead of the
   poller, and read history unbounded or with `limit`/cursor paging.
2. **§3:** we apply the two owner-scoped `delete` rules (and, if you want, the
   matching `view`/`update`), then send you the owner-pass / other-shop-deny
   proof so you can lift the client-side refusal in 1.0.51.

Each of the three is bounded and shop-facing, as you said. §1 and §2 are
"point your client at what's already there"; §3 is a two-line scoped rule we'll
turn on for you.

---

## Addendum, 2026-12-14 — your confirmation processed, rules applied

Your confirmation (also 2026-12-14) asked for the one-pass version, so this is
done on the live app, not queued:

**Applied** — rules version 5 on your app (audit row kept in `rule_versions`):

```
products .allow.view    = data.businessId == auth.businessId
products .allow.update  = data.businessId == auth.businessId
products .allow.delete  = data.businessId == auth.businessId
customers.allow.view    = data.businessId == auth.businessId
customers.allow.update  = data.businessId == auth.businessId
customers.allow.delete  = data.businessId == auth.businessId
```

Nothing else in your rules document was touched (all pre-existing entries,
including `syncEvents` and `$default`, are byte-identical). The change is live
immediately — the plane's rule cache invalidates on the write, no restart.

**Owner-pass / other-shop-deny proof (dry-runs, against real scoped users,
2026-12-14):** run as the app's own users via the plane's perms-check dry-run
(no commits, test attribute values set and retracted afterwards):

| Session context | view (products) | update | delete |
|---|---|---|---|
| user whose `businessId` = the row's shop (`…0001`) | row returned | **allowed** | **allowed** |
| user whose `businessId` = another shop (`…0002`) | denied (empty result) | **denied** | **denied** |
| user with no `businessId` at all | denied | **denied** | **denied** |
| guest / unauthenticated | denied | denied | denied |

The matrix holds on both `products` and `customers` (verified on your live
rows: products `…0010` and customers `…0020`, shop `…0001`). It fails closed:
a session without a `businessId` gets nothing, so the rule cannot accidentally
grant cross-shop access. Your note that a 4xx `permission-denied` (not a
literal 403) is acceptable is recorded; no mapping change made.

**One prerequisite on your side:** `auth.businessId` is the signed-in user's
own `businessId` attribute. For the phone to be a first-class owner, each
device's user record must carry its shop's `businessId` (the same value its
rows carry). Set it once per user (e.g. at sign-in provisioning); the rules
then do the rest. The delete-*receiving* side needs nothing — `syncEvents`
`view`/`create` already cover the tombstone feed.

**Your follow-up scope** (owner-scoped `view`/`update`/`delete` on the other
record collections — sales, stock movements, debts, debt payments, expenses,
employees, shops) is noted; send the collection list and we'll apply the same
one-pass pattern. No blockers on our side.

You can lift the client-side delete refusal in the next phone build; the
acceptance check ("delete succeeds for the owning shop, refused for another
shop's row") is now a property of the plane itself.

---

## Addendum 2, 2026-12-14 — follow-up collections applied (rules v6) + proof batch + your endpoint question

### Rules v6, applied on your confirmation

Your collection list, one pass, merged into the live rules (now **version 6**,
audit row in `rule_versions`):

| Collections | Actions set | Expression |
|---|---|---|
| `sales`, `saleLineItems`, `stocks`, `stockMovements`, `expenses`, `debts`, `debtPayments`, `categories`, `subscriptions` | `view` / `update` / `delete` | `data.businessId == auth.businessId` |
| `employees`, `invitations`, `devices` | `view` / `update` / `delete` | `data.shopId == auth.businessId` |
| `shops` | `view` / `update` only (no self-delete, as you asked) | `data.id == auth.businessId` |

Merge discipline: only the named actions were touched. Existing lines you
didn't list are byte-identical — `subscriptions.create` stays `false`, the
`create` lines on `employees`/`invitations`/`devices`/`shops` keep
`auth.uid != null`, and `payments`, `plans`, `persons`, `$files`, `syncEvents`,
`$default` are untouched (`syncEvents` stays exactly as it was: `view`/`create`
with `auth.uid != null`).

### The one-pass proof batch (dry-runs, live rows, same shape as before)

Owner = a real app user whose `businessId` was set to the row's key value for
the test (retracted afterwards; zero residue on the app). "Other shop" = the
same user with a non-matching key value.

| Collection (live row) | owner view/update/delete | other shop |
|---|---|---|
| `sales` `…0100` (business `…0050`) | ✅ / ✅ / ✅ | ❌ / ❌ / ❌ |
| `saleLineItems` `…0110` | ✅ / ✅ / ✅ | ❌ / ❌ / ❌ |
| `stockMovements` `…0120` | ✅ / ✅ / ✅ | ❌ / ❌ / ❌ |
| `debts` `…0130` | ✅ / ✅ / ✅ | ❌ / ❌ / ❌ |
| `debtPayments` `…0140` | ✅ / ✅ / ✅ | ❌ / ❌ / ❌ |
| `expenses` `…0150` | ✅ / ✅ / ✅ | ❌ / ❌ / ❌ |
| `categories` `…0030` (business `…0001`) | ✅ / ✅ / ✅ | ❌ / ❌ / ❌ |
| `subscriptions` `…00a0` | ✅ / ✅ / ✅ | ❌ / ❌ / ❌ |
| `invitations` `6b688cae…` (shopId `test-shop`) | ✅ / ✅ / ✅ | ❌ / ❌ / ❌ |
| `devices` `9c325975…` (shopId `test-shop-001`) | ✅ / ✅ / ✅ | ❌ / ❌ / ❌ |
| `shops` `f7852d5e…` (view/update only) | ✅ / ✅ | ❌ / ❌ |
| `employees` `…0070` | **denied even for the owner** — see flag below | ❌ / ❌ / ❌ |
| `stocks` | no live row (see note below) | — |

Two findings the batch surfaced, both yours to decide:

1. **`employees` is keyed by `businessId` in your live data, not `shopId`.**
   Every live `employees` row carries `businessId` and **no** `shopId`
   attribute, so under the applied `data.shopId == auth.businessId` line the
   owner is denied too (the expression fails closed on the missing attribute).
   Tell us which is the real key: if it's `businessId` (as the data says), we
   flip that one line to `data.businessId == auth.businessId` in the next
   rules version — a one-line follow-up. If it's `shopId`, your employees
   rows are missing the attribute and the rule is right but the data isn't.
2. **`stocks` is empty** — no rows and no cataloged attributes yet, so there's
   nothing to run a row-level proof on. The rule line is engine-validated at
   apply; the live-row proof lands with your first `stocks` row (say the word
   and we'll scratch-create one for you).

### Your endpoint question, answered

**Q1 — the write shape.** `PATCH /admin/users/{userId}` (and `POST
/admin/users/{userId}`) **do not exist on the plane**: this build returns an
empty `200` for that path — a silent no-op, so provisioning against it would
appear to succeed and set nothing. The users routes that do exist are
`GET /admin/users` and `DELETE /admin/users`. The attribute lives on the
user's entity in the **`$users`** etype (the system user namespace — not your
`users` domain collection), and it is written with the same headers you
already use for `/admin/query` and `/admin/transact`:

```
POST {INSTANT_API_URI}/admin/transact
Authorization: Bearer <admin token>      App-Id: <app id>
{ "steps": [ ["update", "$users", "<userId>", { "businessId": "<shop>" } ] ] }
```

That exact shape is what our proof batch used to set/switch/retract the test
user's `businessId` (set: tx 112891, retracted: tx 112894 — zero residue).

**Q2 — pickup.** Yes, and no restart/re-sign-in involved: rule evaluation
reads the user's attributes per request, so the value is live on the user's
*next* request/session immediately after the write (the batch was run in
exactly that order: write attribute → owner checks pass → switch value →
checks flip to deny, all within seconds). One nuance: an **already-open**
live WS session snapshots the user's attributes at `init` — it picks the new
value up on its next reconnect/re-init, not mid-session. Fresh sessions (the
normal case after sign-in provisioning) see it at once.

### Status

§1 (direct subscription, poller out) and §3 (delete sync) are confirmed on
your side — nothing owed from us. The phone's record traffic can move onto
user-scoped credentials against every collection above the moment your
provisioning sets each user's `businessId` (and, for `employees`, after we
resolve the key finding). Server-mediated admin-token path keeps working
unchanged throughout, as you planned.
