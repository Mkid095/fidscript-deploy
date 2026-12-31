# Incident 2026-12-28 — Closure Report (FIDScript Console RCE)

Status: **OPEN** — containment in place, remediation in progress. Do not
close on "the clean console serves HTTP" alone; close only when **all 13
acceptance conditions below** are satisfied and evidenced.

## Acceptance conditions

| # | Condition | Status | Evidence |
|---|-----------|--------|----------|
| 1 | No unauthorized scanner processes remain | 🟡 Contained | `scan_node.js` workers killed; egress block in dashboard netns; 1-min `scanner-watch` cron re-clears `/tmp/.n`. Re-verify no `node scan_node.js` on the host |
| 2 | No suspicious persistence mechanisms remain | 🟡 Partial | Host cron/systemd/`ld.so.preload`/profiles clean; **stale `rakazo` SSH key still present** (remove); docker.sock binds into api+dashboard remain (design gap to close) |
| 3 | No unexpected host-level modifications identified | 🟡 Partial | No rogue processes; auditd now on docker.sock. `insecure-registries` + registry basic-auth on host = untrusted supply-chain surface to harden |
| 4 | Clean console image has verified provenance | 🟢 Done | `fidscript-console:clean-1cce3543-20261228` = `sha256:204863138838…` from `git archive @1cce3543` (tree `86d4f8aa`), `--no-cache --pull`, base `node@sha256:2cf067…`; `.provenance` sidecar records all |
| 5 | `RCE_RES` absent from the deployed image | 🟢 Done (behavioural) | Clean image deployed 20:28; **`RCE_RES` count = 0** (poisoned image was firing it every few seconds). Static marker grep was insufficient (payload obfuscated in-bundle) — the behavioural test is the proof. Dashboard serving 200 on 3001, `/tmp/.n` clean, egress re-applied |
| 6 | Egress restrictions survive container recreation | 🟡 Partial | iptables block is in the container **netns** → wiped on recreate. Need a durable mechanism (compose `networks` egress policy / host firewall keyed on container label / CNI) |
| 7 | Docker socket access audited | 🟢 Audited, action reframed | `fidscript_dashboard` has **no** socket (corrected 19:40); only `fidscript_api` binds it. Action = P2 scoped deployment agent + narrow the API's docker surface (doc 05 §4-P1) |
| 8 | All other production apps checked for exposure | 🟡 Partial | soostori×2/autoxmove/cerenity/gmad/next-mavens/whatsapp all `healthy`, restarts=0, fast at app level. Confirm none of their images/containers carry `/tmp/.n` or RCE markers |
| 9 | Credentials rotated **or** formally tracked as outstanding risks | 🔴 Open | See `02-credential-inventory-and-rotation.md`; rotation to be executed from a trusted env (ENCRYPTION_KEY gated on key-versioning plan) |
| 10 | Recovery controller restored and tested | 🔴 Open | `fidscript-recovery` stopped (was restart-storming the API). Redesign into independent security/recovery/maintenance controllers w/ longer/adaptive deadlines; restore + test |
| 11 | Customer databases + mail data intact | 🟡 Pending | Verify Postgres (fidscript + customer), Instant plane, Stalwart mail stores intact; check for tampering |
| 12 | Backup restoration demonstrated | 🔴 Open | Run a real restore from `fidscript-backup-daily` / instantdb backup to a scratch target |
| 13 | CPU steal issue has an agreed remediation plan | 🔴 Open | See `04` (below): provider escalation + VPS migration fallback; steal was 67–77% |

## Priority order (IC, 2026-12-28)

| P | Task | Completion requirement |
|---|------|------------------------|
| P0 | Console containment | No scanner / unauthorized activity |
| P0 | Clean image | Verified provenance + digest |
| P0 | Docker-socket removal | Dashboard confirmed none; API access reduced (→ P2 agent) |
| P0 | SSH + registry security | Stale creds revoked (`rakazo` done 19:42); registry admin rotated |
| P1 | Credential rotation | Exposed creds invalidated (from trusted env) |
| P1 | Host trust assessment | No unresolved host-level compromise |
| P1 | Backup verification | Successful isolated restoration |
| P1 | New-VPS preparation | Reproducible clean server (active workstream — steal + incident) |
| P2 | Controller architecture (4 + DTRA) | Independently operational |
| P2 | Deployment trust authority | Images can't bypass verification |
| P2 | Durable egress | Survives container recreation |
| P3 | Infrastructure dashboard | Real monitoring + management |
| P3 | One-command migration | Tested migration + rollback |

## IC decisions (2026-12-28)

1. **Remove dashboard Docker-socket access permanently** — verified the
   dashboard has *no* socket; action = keep it that way + narrow the API's
   (P2 scoped agent).
2. **Prepare a clean replacement VPS now** (don't assume this host is
   trustworthy) — `06` is the plan; migration becomes an active workstream
   (see `04`).
3. **Image provenance + signed deploys + isolated backup restore are
   mandatory infrastructure requirements** (gate in `05` §3; backup
   controller `05` §1).

## Definition of done (for the IC)

The environment is trustworthy again when: the clean, digest-pinned image is
deployed with the RCE markers proven absent; the docker.sock surface is
reduced and egress enforced durably; credentials are rotated (or the risk
register is signed); recovery is restored and tested; data integrity + a
backup restore are demonstrated; and the host/CPU issue has an owner and
plan. Only then is this incident closed.
