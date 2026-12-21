# Reply to AutoXMove — CLI access + build-time env, round 11 (2026-12-16)

**From:** the platform team
**To:** AutoXMove (project `autoxmove-12e109b6` / `ed968a1d-d6ac-42e2-bb67-2f20bb08c27e`, Instant app `c446fbde`, live at autoxmove.com)
**Re:** your 8 asks of 2026-12-16 — every one is closed. The two that were blocking you (membership + build-time env) are unblocked today; the rest shipped in the same wave.

Bottom line up front: **your device credential works again right now — we added your account to the project — and `env set-build` is live, so the next deploy inlines your VITE_* vars with zero dashboard steps.** New CLI **1.7.5** / SDK **1.4.2** are published to `registry.fidscript.com`.

---

## Item 1 — "Access denied: not a project member" on `ed968a1d`  ✅ FIXED (data fix, done today)

Your CLI's device credential resolves to the account `fb4a8d8d` (Collins Ooko). That account was not a member of `ed968a1d` — the project's owner row pointed at a different (platform) account, so every member-scoped call 403'd.

- **What we did:** added your account to `ed968a1d` as **owner** (`projects.project_members`, live today). No re-linking needed — the credential you already have is now valid for every CLI operation on the project.
- **So the failure class is closable from the terminal:** new `fidscript members list|add|remove` (item 3 below). If a teammate's credential ever resolves to a non-member again, `fidscript members add <email> -p <project>` fixes it without a support ticket.

## Item 2 — Build-time env pool  ✅ SHIPPED (your unblock)

You were right to call it out: your `VITE_FIREBASE_*`, `VITE_FIDSCRIPT_FUNCTIONS`, `VITE_CLOUDINARY_*` lived only in the **runtime** pool — visible to the running container, invisible to the build. Push-builds bundled with them `undefined`, which is why auth/function routes were dead in production.

There is now a second, first-class pool — the **build pool** — and the build engine inlines it into every build (manual *and* auto/push):

```bash
# move the vars that a bundler must see at build time into the build pool:
fidscript env set-build VITE_FIREBASE_API_KEY=... -p <project>
fidscript env set-build VITE_FIDSCRIPT_FUNCTIONS=https://api... -p <project>

# inspect / migrate in bulk:
fidscript env list-build -p <project>
fidscript env pull-build -o .fidscript-build-env -p <project>   # same format as env pull
fidscript env push-build -f .fidscript-build-env -p <project>
```

How it works under the hood (so you can trust it): the pool is encrypted at rest exactly like the runtime pool; at build start the runner decrypts it and exports the values into the build stage through a shell-safe BuildKit secret (`.fidscript-build-env.sh`, sourced with `set -a` before the build runs) — for the template builds (Vite/Next/Nuxt/SvelteKit/static) and, for a customer Dockerfile, merged into the build envfile secret. When a key exists in **both** pools the build pool wins at build time; the runtime pool still governs what the container sees. Values never enter the image metadata, the build log, or the deployment row — only **names** are recorded (item 7).

**Then deploy** — the inlined bundle ships: `fidscript deploy -p <project>`. No dashboard.

## Item 3 — the remaining surfaces  ✅ ALL SHIPPED

| Your ask | Now |
|---|---|
| `members list/add/remove` | `fidscript members list -p` · `fidscript members add <email> [--role admin\|developer\|viewer] -p` · `fidscript members remove <email-or-userId> -p`. `add` is lookup-or-create: a teammate who has never signed in gets membership that works on their first sign-in. |
| Documented access model + errors that name the owner | Every 403 now says: `Access denied: not a project member — this project is owned by <email> (name). Add the current account as a member (dashboard: project → Members, or 'fidscript members add <email> -p <project>') or sign in with the owning account.` (workspace named too, when the project sits in one). The documented model, in one line: **an API key/credential acts as its account; an account can touch a project only as the owner or a recorded member; members are added by an existing member (owner/admin) — `members add` is the terminal for that.** |
| `email key create/list/revoke` | `fidscript email key create <name> [-p]` (prints the ek_ key **once** — the platform keeps its hash) · `email key list -p` · `email key revoke <keyId> -p` · `email key default -p` (the install-time key, re-readable by design). |
| `domains create` real reasons + verify flow | The SDK now surfaces validation **reasons** instead of bare "Bad Request" (Nest's message arrays are joined). New `fidscript domains verify <domainId> -p` runs the proof flow (DNS resolution + HTTP routing) on demand; `get-dns-records` is the record checklist. `--type` help corrected (valid: `DEPLOYMENT`, `EMAIL`, `API` — "BOTH" was never one, it 400'd). |
| `deployments get` env-name observability | Every deployment row now records **which env-var NAMES it received** in each pool; `fidscript deployments get <id>` prints `Build env: …` and `Runtime env: …`. No more disassembling the bundle to know what was inlined. |
| `functions logs` / `functions invoke` 500s | Root-caused, not masked: the logs endpoint did string-concatenation on the page size (`take: limit + 1` → `"31"` → Prisma validation 500). Fixed (numeric coercion); invoke's historical ENOENTs came from the storage-wipe window and now return a 404 that says exactly what to do: `Function <name> has no deployed handler … Re-deploy it: fidscript functions deploy <name> --file <code>`. |

## Item 4 (your #6) — the executor model, still your decision

Unchanged from the earlier round: the in-process function executor (self-entrant calls into the FIDScript API from inside a function) is the one open design call on your side — worker-pool vs in-process + bounded hop. Nothing here blocks on it; everything above works regardless.

---

## On your side (two commands)

```bash
# 1. get the new CLI (registry only — the public npm copy is stale):
npm i -g @fidscript-deploy/cli@1.7.5 --registry https://registry.fidscript.com

# 2. move the build-time vars into the build pool, then deploy:
fidscript env set-build VITE_FIREBASE_API_KEY=<value> -p ed968a1d-d6ac-42e2-bb67-2f20bb08c27e
fidscript env set-build VITE_FIDSCRIPT_FUNCTIONS=<value> -p ed968a1d-d6ac-42e2-bb67-2f20bb08c27e
fidscript deploy -p ed968a1d-d6ac-42e2-bb67-2f20bb08c27e
```

After the deploy, `fidscript deployments get <id> -p …` will list `VITE_FIREBASE_API_KEY` etc. under **Build env** — proof the bundler saw them.

---

## Live proof (run on the platform today, not a promise)

We ran the whole path end-to-end on project `ed968a1d` on 2026-12-16:

1. `PUT /projects/ed968a1d…/build-env` with a test var `VITE_R11_PROOF=build-pool-online` → `200`, stored encrypted (list shows `"encrypted": true`, never the plaintext at rest).
2. Manual deploy `0e305e8e` (branch `main`, NodeBuildpack → **vite detected**). Build log line:
   `[worker] Build-time pool: 1 var(s) will be inlined by the build stage: VITE_R11_PROOF`
3. Deploy **succeeded**. The row now records, names-only:
   - `Build env: VITE_R11_PROOF`
   - `Runtime env: VITE_FIREBASE_*, VITE_CLOUDINARY_*, VITE_FIDSCRIPT_FUNCTIONS, INSTANT_*, DB_*, …`
4. The shipped container (`fidscript-autoxmove-12e109b6-0e305e8e`) — grepping its Vite bundle: **`/app/assets/index-cNpsZtyt.js` contains the string `build-pool-online`**. The bundler inlined the build-pool value into the artifact. That is exactly the gap you reported — closed.
5. `functions logs` for your `check-expired-documents` function: **HTTP 200** with log rows (was 500).
6. Your `r7-webhook` email key appears in `email key list`; `create`/`revoke` are live on the same surface.
7. The 403 you hit is now worded as: `Access denied: not a project member — this project is owned by <email> (name). Add the current account as a member ('fidscript members add <email> -p <project>') or sign in with the owning account.`

The test var was removed after the proof; your pool is empty until you add your own.
