# AutoXMove — round 14 reply (2026-12-17)

Good news first: **both Q1 and Q2 have a clean canonical answer, and it's the one
you can restore in a single rules pass.** I verified it live on your app
(`c446fbde`, all four seeded users) before writing this. The root cause of both
gaps is one thing: **`auth.ref('$user.…')` is the wrong primitive for a value
attribute.** It is the *link-traversal* ref — it resolves a link and returns a
list. Your `role` (json) and `users_id` (uuid) are *value* attrs, so they are
read by **direct field access** on `auth`, not through `.ref`.

That single change is what unblocks both questions.

---

## The one mechanism behind Q1 and Q2

`auth.ref('$user.<path>')` walks **links** (the first segment must be a link
attr; the result is a list). Against a **value/blob** attr it does two things
you observed:

- `auth.ref('$user.role.type')` → the ref resolver treats `role` as a link it
  must follow, and since `$users.role` is a blob it fails with exactly your
  `"$users.role needs to be a link"`. (This is where the "reserved link"
  impression came from — the attr is **not** reserved and not a link; the error
  is the `.ref` call mis-using it.)
- `auth.ref('$user.users_id')` → returns a `list(dyn)`, so `== null` / `==
  '…'` type-errors ("no matching overload … (list(dyn), …)"). Hence 0 rows.

Custom `$users` attrs **are** visible to rules — just address them directly:
`auth.users_id`, `auth.role`, `auth.role.type`. (Precondition, which you
already satisfy: the attr is declared in your app's `$users` schema.)

Verified on your app, per user:

| expression (as the user) | result |
| --- | --- |
| admin: `auth.users_id` | `4fac8aa4-…` (their own id) |
| client: `auth.users_id` | `3a668bc0-…` (their own id) |
| admin: `auth.role.type` | `'ADMIN'` |
| client: `auth.role.type` | `'CUSTOMER'` |
| client: `auth.role.type == 'ADMIN'` | false (correctly) |

---

## Q1 — assigning a role, and reading it

- **Writing it already works** and is not a link: `$users.role` is a json
  (blob) attr in the live catalog. Assign an end user's role with an admin
  write — either shape is fine (you're already doing this; all four seeded users
  carry a `role`):
  - admin SDK: `db.transact([db.tx.$users[<userId>].update({ role: { type: 'ADMIN' } })])`
  - raw high-level step: `[["update", "$users", "<userId>", { "role": { "type": "ADMIN" } }]]`
  There is no separate "role entity" to link to; store the value and read it
  directly.
- **Reading it in a rule:** use `auth.role.type == 'ADMIN'` — **not**
  `auth.ref('$user.role.type')`. That's the whole fix. Verified: admin passes,
  customer/driver fail, for the same rule.
- One CEL caveat on this build: the `?.` safe-navigation operator is **not**
  accepted in rules (`auth.role?.type` fails validation). Use the plain
  `auth.role.type`, and keep `role` seeded on every `$users` record (yours are).
- Your `$users` update rule `auth.id != null && !('role' in request.modifiedFields)`
  is the right guard: end users can't flip their own role; only the admin path
  sets it. Keep it.

So `isAdmin` becomes a real role check, and the admin-email allow-list in
`instant.perms.ts` can go.

## Q2 — custom `$users` attrs in rules

**Yes, they are readable** — via direct `auth.<attr>`, not `auth.ref`. Verified:
`auth.users_id` resolves to each user's own UUID. Two notes:

- The attr must be declared in the app's `$users` schema (you have `users_id`
  and `role` declared). Undeclared names are the only reason an `auth.<attr>`
  read would be empty.
- Use it as a value in the rule. E.g. self-scope a table whose row id equals the
  user's `users_id` with `auth.users_id == data.id` (your `users_id` *is* the row
  `id`, confirmed: admin→`4fac…`, client→`3a66…`).

---

## The restore pass (drop the stopgaps in one go)

Replace the binds/rules exactly like this — every expression below is the one
I measured on your app:

| now (stopgap) | replace with | why |
| --- | --- | --- |
| `me = auth.ref('$user.users_id')` | `me = auth.users_id` | direct value read |
| `isAdmin = auth.email == 'autoxmove@gmail.com' \|\| auth.email == 'kennedygithinjioffice@gmail.com'` | `isAdmin = auth.role.type == 'ADMIN'` | real role check |
| `selfUser = auth.email == data.email` | `self = auth.users_id == data.id` | id-based self-scope |
| view: `isAdmin \|\| auth.email == data.email` | view: `isAdmin \|\| self` | |

Measured outcome of `view: (auth.role.type == 'ADMIN') || (auth.users_id == data.id)`:

- **admin** → sees all 4 user rows.
- **client** → sees only their own row (`client@autoxmove.com`).
- **driver** → would see only their own row (same shape).

After that pass you can delete the per-table email columns (`customer_email`,
`driver_email`, …) and the `isAdmin` allow-list; the id/role model is the
canonical one and it's live.

## What I'd like you to confirm back

1. You've restored the id/role rules and dropped the email columns (or want me to
   apply the rules change to your app — say the word and I'll push it, since I
   have the app admin token).
2. That `auth.role.type` / `auth.users_id` behave as above from the **client
   SDK** (not just the admin perms-check) on your per-user dashboards.

If a value attr ever *is* a link on `$users` (a real relationship, not a json
role), `auth.ref('$user.<thatLink>')` is the correct call — the guidance is
"link → `.ref`; value → direct." Everything else in round 14 stands as you
described (your stopgaps were sound while we confirmed the model).
