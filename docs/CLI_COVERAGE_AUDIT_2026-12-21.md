# CLI Operational-Coverage & Permission Audit — 2026-12-21

Question: for an operator who selects **all permissions**, does `fidscript`
expose every operational surface, with **no blocked parts**?

## 1. Permission model — "all permissions" really means no scope blocks

- **"All permissions" = the OWNER role = `['*']`** (`organization.service.ts:10`).
  The role-level wildcard is expanded: `hasPermission` returns true when the
  permission list contains `*` (`organization.service.ts:421`).
- A CLI key issued for "all permissions" carries an **empty scope list**, which
  is the keys table's own contract for "everything"
  (`auth-device-link.service.ts:408`: *"Empty = all of it"*).
- `ScopeGuard` treats an **empty** `keyPermissions` as *no restriction*
  (`scope-guard.ts:21-25`): the key may do anything its own boundary allows.
- So a full-permissions CLI key passes **every `@RequireScope`** with no 403.
  There is **no permission-level blocked part** on the operational (project)
  surface.

## 2. The two boundaries that remain — both intentional, not bugs

| Boundary | Mechanism | What it means |
|---|---|---|
| **Project membership** | `ProjectMemberGuard` | A key acts only within projects its user is a member of. "All permissions" ≠ "all projects." Correct boundary. |
| **Platform-level admin** | `ROLES_KEY ['ADMIN','OWNER']` / `PlatformAdminGuard` | The platform operator surface (setup wizard, platform backup destination, platform admin password, platform secrets) is **not** reachable by a CLI account key — by design. These are the only "blocked parts," and they should stay there (console/operator territory). |

Conclusion: for day-to-day **operational** work, a full-permissions member has
nothing blocked in the CLI. The only non-CLI paths are the platform-operator
surface (correctly) and other people's projects (correctly).

## 3. Where the CLI is comprehensive (the core is covered deeply)

Sub-command counts (from a fresh 1.8.0 install):
`deployments 28 · registry 43 · instant 23 · email 11 · functions 11 ·
github 8 · observability 8 · cron 7 · storage 6 · whatsapp 9 · queues 7 ·
env 9 · databases 5 · projects 7 · monitoring 5 · applications 4`
plus operator commands `doctor`, `status`, `update`, `logs`, `secrets`.
Every one of the main project surfaces has a real, deep CLI.

## 4. Gaps — operational surfaces the API exposes that the CLI does not

These are the "comprehensive access" holes. A full-permissions user can do
these in the console/API but has no `fidscript` verb for them:

| # | Surface (API) | CLI state | Gap |
|---|---|---|---|
| 1 | **AI** (`projects/:id/ai`, `ai:read/write`) | none | `fidscript ai` |
| 2 | **Realtime** (`projects/:id/realtime`, `realtime:read/write`) | none | `fidscript realtime` |
| 3 | **Application lifecycle** (`applications`) | `list`/`install`/`status` only | `update`/`remove` (M4 incomplete) |
| 4 | **Backup / restore / migrate** (`admin/platform-backup`, M7) | none | `fidscript backup/restore/migrate` (M7) |
| 5 | **Email sub-surfaces** | analytics/domains/mailbox/send/templates/webhook/inbox/keys covered | reputation, resend, ops, sender-identities, catch-all, activation, message export/import |
| 6 | **Org roles & teams** | `members` covers membership | role CRUD, team management, invites |
| 7 | **Project health** (`projects/:id/health`) | none dedicated | `fidscript <project> health` |

Priority reading: **#4 (backup/migrate)** is the highest-value gap (it is the
"move the VPS without data loss" promise and the biggest M7 item); **#1/#2
(AI, realtime)** are simple one-to-one surfaces; **#3/#5/#6** are completeness
polish; **#7** is a one-liner.

## 5. Verdict

- **No blocked parts** from a permissions standpoint: "all permissions" =
  empty-scope key = passes every scope guard; role `*` is expanded; the only
  non-CLI paths are intentional (other projects, platform-operator surface).
- **Coverage is comprehensive for the core, with 7 known gaps** (table above).
  The CLI is a strong operational surface, not yet a *complete* one. The
  recommended fill order: backup/migrate (M7) → AI → realtime → app
  update/remove → email sub-surfaces → org roles/teams → project health.
