# Reply to Soostori — FIDScript platform requests, 2026-12-09

**From:** the platform team
**To:** Soostori (web + desktop/mobile apps, hosted on FIDScript; project
`4e407527-b78` "soostori", Instant app `487be5c5-…`)
**Re:** the feature request of 2026-12-09 — what landed, what you should
check now, and what is a design call you should make.

Every item below was shipped to the live platform on 2026-12-09 and
verified against `api.fidscript.com`, not against a staging copy.

---

## 1. The 404s you saw — root cause found, fixed on both sides

Your report said the CLI 404'd on `projects get`, `deployments`,
`observability`, `functions`, `databases`, and `instant status` — all of
them "Resource '/api/v1/projects/…' not found" — and that the routes had
"disappeared". They did not disappear. The cause was in our CLI, and the
second half of the cause was that the error message hid it:

1. **The CLI printed truncated project ids.** `fidscript projects list`
   displayed the id truncated to 12 characters (`4e407527-b78`). Copy that
   back into `projects get 4e407527-b78` and the API could not find a
   project with that id — it resolves a project by its **full UUID** or its
   **slug** (`soostori-e1f845c4`), and a 12-character fragment is neither.
   Every one of the six failing command groups carries the same project id
   in its URL, which is why they all failed at once while `projects list`
   (which takes no project id) kept working.
2. **The SDK swallowed the server's answer.** On any 404 the SDK rewrote
   the message to `Resource '<url>' not found` and threw away the body —
   which is where the API said `Project not found`. The failure looked like
   a platform outage instead of what it was: a truncated id.

What changed, live today:

- **The API now resolves a UUID fragment.** `GET /api/v1/projects/4e407527-b78`
  answers 200 (it resolves to the one project that fragment names, and
  refuses a fragment that is too short or ambiguous, saying so in the
  message). This covers all six command groups at once, because they share
  the one project-address resolution. Full UUIDs and slugs work as before.
- **404s now carry the server's real reason.** The SDK (1.0.8, published
  to the registry) reports
  `Resource '/api/v1/projects/4e407527-b78' not found — Project not found`,
  not a bare "not found".
- **The API says what version it is on.** Every response now carries
  `X-Api-Version` and `X-Api-Build`, and when a client names the version it
  targets (`X-Client-Version`, which the new SDK sends), any 4xx answer
  carries `X-Api-Version-Mismatch` with the two versions. A stale CLI no
  longer fails in silence — it gets an "update the client" signal on the
  very response that failed.

**What you should do now:** update to CLI **1.4.4** / SDK **1.0.8**:

```
npm i -g @fidscript-deploy/cli@1.4.4 --registry https://registry.fidscript.com
```

and re-run the exact commands from your table. With 1.4.4,
`fidscript projects get 4e407527-b78` (the truncated id your `list` printed)
works — the fragment resolves on the server. `--full` ids and slugs keep
working too.

### Your §2.3 question, answered

> Confirm what identifier the per-project routes expect.

Full UUID (36 characters), the slug, and — since today — a **unique**
UUID fragment of 8+ hex characters. A fragment that could name two
projects is refused with a message saying it is ambiguous, not guessed.

---

## 2. Deployment management — the operator path you asked for

### `fidscript deployments deploy` — manual trigger, CI shape

New in 1.4.4. Trigger a build from the operator seat, without waiting for a
push webhook:

```
fidscript deployments deploy -p 4e407527-b78 --branch main            # build the branch tip
fidscript deployments deploy -p 4e407527-b78 --ref <full-sha>        # build an EXACT commit
fidscript deployments deploy -p 4e407527-b78 --branch main --watch   # and stream the log
```

`--watch` streams the build log to the terminal until it lands — the Vercel
shape — and on failure prints the failure line(s) instead of a bare status.

The **build-from-an-exact-commit** part is new on the platform side: the
build runner used to clone a branch and build its tip only; it now checks
out the commit you name, so CI can rebuild any known SHA, not just whatever
the branch happens to point at.

### Webhook delivery record — dropped pushes become visible

Every push the edge sees is already recorded on the platform (accepted,
duplicate, superseded, wrong branch, auto-deploy off) — what you were
missing was a way to *read* it. New today:

```
fidscript deployments deliveries -p 4e407527-b78
```

prints, newest first:

```
Last event: accepted @ commit 9a1f3c2 (2026-12-09T07:12:00Z)
Live commit: 9a1f3c2…
2026-12-09T07:12:00Z  accepted          9a1f3c2 → build SUCCESS
2026-12-08T22:03:11Z  superseded        4be07d1
2026-12-08T14:00:41Z  duplicate_commit  2c0d1a8
```

For an `accepted` delivery the record shows the build it started, its
status, and — when the build failed — the failure line from the build log.
`API: GET /api/v1/projects/{id}/webhooks/deliveries` (SDK:
`deployments.webhookDeliveries(projectId, { limit })`).

So "the site is still on the 12-04 build" is no longer a guess: the two
pushes you found dropped show up here as rows, with the *outcome* that
dropped them. (If the two 12-08/09 pushes never reached the platform at
all — GitHub side, not platform side — there is no row for them, and the
`Last event` line tells you when the edge last saw *anything*, which is the
line to watch.)

### Deployment history (your §1.2)

`fidscript deployments list` already returns commit, branch, status, build
time and URL — it was working before; it 404'd for you only via the
truncated-id bug (§1). `get <id>` shows the full record including build
duration. With §1 fixed, §1.2 is a read, not a build.

---

## 3. Observability (your §3)

All of it is live and was verified against the project today:

```
fidscript observability requests  -p 4e407527-b78   # total, 2xx/4xx/5xx, p95, top routes
fidscript observability failures  -p 4e407527-b78    # the failed requests, newest first
fidscript observability logs      -p 4e407527-b78    # the app's container logs
fidscript observability containers -p 4e407527-b78   # the log streams by name
```

Sample from the live read, last hour: 977 requests, `2xx 720 · 4xx 252 ·
5xx 1`, p95 1.4 s, busiest route `POST /api/v1/cloud/transact` (287 req,
192 failed). The 192 failures are visible in `observability failures` and,
side by side, in the app's own log — which shows the reason:

```
[/api/v1/cloud/transact] refused: customers:6aa5a9d0… does not belong to 37cee457…
```

That is a data-permission rule inside the app's Instant setup, not a
platform fault — a table permission or query context is rejecting the
requesting user. This is now one CLI command away instead of a curl
reconstruction, and the console's Deployment → Traffic & Logs and
Monitoring pages show the same numbers.

The console's per-project log reader was also empty for everyone — a
time-window unit bug in the log reader (an "hour" that was actually 3.6
seconds). Fixed and deployed the same day; project log pages now load.

---

## 4. The data plane (your §4)

### 4.2 — health signal: shipped

`instant status` now answers, and it carries the data plane's own state:

```
fidscript instant status -p 4e407527-b78
fidscript instant health -p 4e407527-b78     # the plane only
```

```
App ID:   487be5c5-…
Data plane: up
Host:      https://apiinstant.fidscript.com
Container: self-hosting-server-1 — running=true, restarts=0, since …
Last flap: none recorded since the platform started observing
```

The platform probes the data plane's own health endpoint every 60 seconds
and records every up→down / down→up transition, so **"it dropped between
10:05 and 10:14" is a fact the platform read** (the `lastFlapAt` field),
not a reconstruction. And the public signal your server code can poll,
no credential required:

```
GET https://api.fidscript.com/api/v1/health/instant
→ { "status": "up", "publicApiHost": "https://apiinstant.fidscript.com", … }
```

Your app can branch on it: data plane `down` → "server is briefly
unavailable, retry", versus `up` → the failure is in your own code path.

### 4.1 — scoped, per-app query credential: not shipped; here is the honest state

You asked for a per-app, scope-limited credential (read/write separated,
per-collection) that your server code can hold instead of riding one broad
token. This is a **design item, not a one-day item**, and we want to be
straight with you about it:

- **The platform today holds one full-privilege admin token per app**
  (generated when the app is provisioned, encrypted at rest, never exposed
  to your application — your app is deliberately given only the app id and
  the hosts, and authenticates with its own user tokens).
- **Self-hosted Instant does not currently expose a scoped-key surface the
  platform could mint from** — no "create a read-only key for collection X"
  endpoint. Building one is greenfield work: a key-minting route, a
  credential store, and enforcement on the query path.

What you *can* do now, and should, since it gets most of the blast-radius
benefit:

1. **Do not put the admin token in server code.** It is not your
   credential; the platform holds it. Your server code should authenticate
   with a **dedicated app-user token** (a specific Instant app user, e.g.
   `soostori-server@`) rather than "one broad token".
2. **Scope that user's access by permission rules** in the Instant
   console: grant it read on the collections it reads (`subscribers`,
   `tills`), write only where it writes. A user token is revocable, is
   per-collection via permissions, and is the closest existing thing to
   what §4.1 asks for.
3. If you want the *credential* itself scoped (a key, not a user), that is
   the feature to co-develop — it needs the Instant side first. Say the
   word and we'll spec it as the next platform item; the answer to "can we
   do this tomorrow" is no, and we'd rather tell you that than half-do it.

---

## 5. What to do this week

1. `npm i -g @fidscript-deploy/cli@1.4.4 --registry https://registry.fidscript.com`
   — the 404s disappear, and the ones that remain say why.
2. Point your CI at `fidscript deployments deploy --ref <sha> --watch`
   instead of trusting the silent webhook; keep the webhook, and check
   `fidscript deployments deliveries` when a push should have built.
3. Fix the `customers` table permission inside the app — the 192
   `/api/v1/cloud/transact` failures are your permission rules refusing the
   requester, and the platform's log now shows you exactly which record
   the user does not own.
4. Branch your error handling on
   `GET https://api.fidscript.com/api/v1/health/instant` so a data-plane
   flap degrades to a readable message.
5. Replace the broad token in server code with a dedicated app-user token,
   scoped by permission rules.

The one genuinely open question for co-development: the scoped
Instant query credential (§4.1) — needs the data plane to gain a
key-minting surface first; everything else in your list is now a fact you
can read instead of a guess.

---

## 6. Your follow-up of 2026-12-11 — the "success" that never stored its
image (§7 of your list), fixed 2026-12-11

Your builds logged `Could not push the image to the registry: registry
password not set` and then fell back to a local container and still
reported SUCCESS. You were right to call that out: the build's last step
was wrapped in a `try/catch` that logged a warning and moved on, so a
"success" could exist with no durable image behind it — the exact gap a
rollback or a second node would trip over later. It is now closed, on
both halves:

**The outcome is a typed fact, not a log line.** Every build records one
of three on its release row (`registry_push_status`, readable on the
deployment):

- `pushed` — the image reached the registry; a daemon prune cannot lose
  it. The deployment's build log says `Pushed <tag>`.
- `skipped` — no registry is installed on this platform; the image is
  local-only **by design**. The log says `Registry push skipped — …`
  and the deployment detail page now shows a check row "Registry push ·
  skipped" in amber, next to the env-var check.
- `failed` — a registry **is** reachable but the image did not get into
  it: missing credential, a refused login, a failed push. The deployment
  now **fails** at that point (status FAILED, `failure_reason` saying
  exactly which half failed) instead of deploying a container whose
  image nobody stored. The log says `Registry push failed — …`.

**The specific failure you hit is fixed.** Two independent bugs produced
"registry password not set" on this host: the secret files were not
mounted where the API looked, and the service read only the plain
environment variable while the platform wires the credential through the
`*_FILE` Docker-secret convention. Both are in: the secret is restored,
the service reads either form, and the docker daemon — which cannot see
the platform's container names — now resolves the registry to its IP
(covered by the platform's `insecure-registries` entries).

What you can check now:

- `fidscript deployments get <id>` prints a `Registry:` line:
  `push pushed (172.24.0.11:5000/fidscript/soostori:v1)` when durable,
  `skipped — …` when local-only, and the reason when it failed.
- The deployments table's inspector shows the same as a check row; a
  `failed` push also fails the build, so the row is red for a reason
  you can read.
- CLI 1.4.6 / SDK 1.1.0, as always:
  `npm i -g @fidscript-deploy/cli@1.4.6 --registry https://registry.fidscript.com`.

Note the wording of "skipped" is deliberate: a platform without the
add-on is not broken — the image is local-only, and the row now says so
instead of pretending durability. Only a registry that is **there** and
was **not** reached can fail the deployment.
