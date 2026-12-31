# FIDScript platform watchdog (`installer/ops/watchdog/`)

Monitoring + auto-remediation + incident heads-ups that ships with every
FIDScript install, so a fresh VPS runs the exact same safety net the
production fleet runs under.

## What it watches

| Target   | Probed when this container exists on the host | Auto-remediation                     |
|----------|------------------------------------------------|--------------------------------------|
| `pg`     | `FIDSCRIPT_PG_CONTAINER` (default `self-hosting-postgres-1`) — the Instant data-plane database | `docker start` → wedged: `restart` → stopped: recreate from the **named volume** (lossless) |
| `server` | `FIDSCRIPT_SERVER_CONTAINER` (default `self-hosting-server-1`) — the Instant data service | compose `up -d`; 5 min degraded → `--force-recreate` |
| `viv-api`| `FIDSCRIPT_VIV_API_CONTAINER` (default `platform-api`) — the VIVENTURE WhatsApp API | `docker restart`; 5 min degraded → compose recreate (compose dir read off the container's own labels) |
| `viv-console` | `FIDSCRIPT_VIV_CONSOLE_CONTAINER` (default `whatsapp-nextmavens`) — the WhatsApp console | `docker restart` (same fallback) |
| `space`  | **always** — host root filesystem              | **never auto-remediates** (content deletion is never safe to automate); the alert text carries the safe prune commands |

A target whose container is not installed is **skipped, not failed** —
on a bare FIDScript VPS only `space` runs; add the Instant or VIVENTURE
stacks and their targets light up with zero config (the defaults already
match those container names; override in `watchdog.env` if you renamed
them).

State machine per target: `UP → DEGRADED (3 consecutive probe failures) →
DOWN`, `RESTORED` on recovery, one notification per transition, with a
3-minute remediation cooldown per target. State persists in
`<OPS_DIR>/.instant-watchdog-state.json`, so a wedge that systemd kills
resumes from disk.

## What it alerts

Per the channel spec `<OPS_DIR>/heads-up-recipients.json` (re-read on
**every** send — changing recipients needs no restart):

- **email** — professional HTML (Fidscript logo, plain-language
  "what happened / what we're doing / what it means for you" sections,
  plus a machine-readable line for tooling). SMTP submission
  `127.0.0.1:587` STARTTLS, credentials from the platform `.env`
  (`FIDSCRIPT_SMTP_ENV`; `SMTP_SUBMISSION_USER`/`_PASS`/`SMTP_FROM`).
- **webhook** — POST of `{state, component, timestamp, incident_ref,
  detail}` when `webhook.url` is set; silently skipped while null.
- **whatsapp (optional third leg)** — texts through the Evolution API when
  the spec's `whatsapp` block is enabled. The send key lives in
  `<OPS_DIR>/viventure-ops.env` (mode 600, **never** in the shared spec).

## Install

```sh
# from the repo checkout (idempotent — re-run after every update)
installer/ops/watchdog/install-watchdog.sh
```

Options: `--ops-dir DIR` (adopt an existing runtime dir), `--user USER`
(unit user), `--skip-systemd` (refresh files only).

The installer:

1. copies `fidscript-watchdog.py` + `incoming-webhook-receiver.py` to
   `/opt/fidscript-deploy/installer/ops/watchdog/` and gates on
   `py_compile`;
2. creates the runtime dir (default `/opt/fidscript-deploy/ops/watchdog`)
   with: the channel spec (from the example, mode 600, if absent), the
   tuning `watchdog.env` (mode 600, commented knobs), and an empty
   `viventure-ops.env` (mode 600, if absent);
3. renders `fidscript-instant-watchdog.service` +
   `fidscript-incoming-webhook.service` from the `.service.in` templates
   with this host's user/dirs, `enable`s and (re)starts both.

After install: **edit `heads-up-recipients.json` to route your alerts**
— until `email.to` is filled, notifications run log-only.

## Tuning (`<OPS_DIR>/watchdog.env`, mode 600)

Every knob the script knows is env-overridable; the file is the operator
surface:

| Var | Default | Meaning |
|-----|---------|---------|
| `SPACE_DEGRADED_PCT` / `SPACE_DOWN_PCT` | `85` / `90` | root-fs usage % for early warning / incident |
| `FIDSCRIPT_LOGO_URL` | `https://fidscript.com/logo.png` | email logo (empty = drop it) |
| `FIDSCRIPT_<NAME>_CONTAINER` | fleet names | which container a target watches |
| `FIDSCRIPT_INSTANT_COMPOSE_DIR` | this host's Instant checkout | where `up -d` runs |
| `FIDSCRIPT_VIV_COMPOSE_DIR` | this host's VIVENTURE checkout | fallback when the container label is missing |
| `FIDSCRIPT_SMTP_ENV` | `/opt/fidscript-deploy/installer/docker/.env` | where SMTP creds live |
| `FIDSCRIPT_OPS_DIR` / `FIDSCRIPT_WATCHDOG_STATE` / `FIDSCRIPT_HEADSUP_SPEC` / `FIDSCRIPT_VIV_OPS_ENV` | derived from install | paths |

## The incoming webhook receiver (`fidscript-incoming-webhook.service`)

The other half of the closed alert loop: a **loopback-only** HTTP
endpoint (default `127.0.0.1:4879`) that accepts alert POSTs — the
VIVENTURE watchdog's JSON, the agreed 3-state channel JSON, or raw
bodies — and fans them into the same email channel. No public ingress,
by design; point external watchdogs at it over an SSH tunnel or keep
them on-host.

## Security notes

- Secrets never live in the repo or in the shared channel spec: SMTP
  creds in the platform `.env`, WhatsApp keys in `viventure-ops.env`
  (600). The spec carries only routing (addresses, URL, instance id).
- Space remediation is deliberately absent — an automated disk cleaner
  is a data-loss vector; the alert carries the safe commands instead.
- The watchdog only ever drives `docker start/restart/rm` + `compose up`
  on its own targets; it never touches the FIDScript API, volumes, or
  unrelated containers.

## Operational notes

- `journalctl -u fidscript-instant-watchdog` — probe/remediation trail.
- The state file is the dedupe source of truth: one notification per
  (component, state) transition, `INC-YYYY-MMDD-NN` refs.
- TEST events: send `{"state":"TEST","component":"channel-test",
  "timestamp":"…","incident_ref":"INC-TEST-…","detail":"…"}` to the
  loopback receiver to exercise the full channel without touching a
  target.
