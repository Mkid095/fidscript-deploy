# FIDScript Infrastructure Security & Integrity Engine — Spec

Architectural principle this incident produced: **compromising one app
container must not automatically compromise the VPS, its other apps, the
customer databases, the deployment infrastructure, or the backups.**

## 1. Four independent controllers + a deployment trust authority

All are host-level, API-independent, separate systemd units, each with its
own resource budget (CPU weight) and failure policy. None depends on the
FIDScript API to run.

**Deployment Trust Authority (DTRA)** — independent of the compromised
applications; the only party that approves images for production (signature
+ provenance + policy). No image deploys without it.

### Security controller
- Container integrity monitoring (process lists, unexpected listeners)
- Unexpected-process detection (flag `scan_node.js`, `/tmp/.n`, `RCE_RES`)
- Egress policy enforcement (per-container outbound allow-list, durable —
  survives container recreation via a host CNI/firewall keyed on container
  label, not the container netns)
- Security alerts (Telegram/auditd)

### Recovery controller
- Service health monitoring with **adaptive/longer deadlines** (never
  restart a merely-slow service; restart-loop detection with a hard ceiling)
- Controlled restarts + startup tiering + dependency recovery
- Data-integrity checks post-restart (pgbouncer userlist resync, volumes)

### Maintenance controller
- Disk management (the SpaceGuard ladder), Docker cleanup, resource
  monitoring.

### Backup controller
- **Independent** of the application API and of the deployment agent; does
  not share unrestricted credentials with it.
- Scheduled + verified backups to **object-locked / offsite** storage.
- Restore drills to an **isolated scratch target** (never straight into
  prod); immutability + retention verification; alerts on failed/overwritten
  recovery points.

A single watchdog that mixes these responsibilities (the old design) is what
turned CPU starvation into a restart storm — separate the concerns.

## 1b. Registry hardening workstream (standalone, high priority)

The internal registry runs **unauthenticated over 5 insecure /16s** with
admin basic-auth kept on the host FS. Workstream:
- Remove unnecessary `insecure-registries` declarations; authenticate + TLS
  (or a single signed-pull external registry).
- Restrict registry access to authorized hosts/networks; separate push and
  pull credentials; restrict production publishing to the DTRA only.
- Audit all repositories/tags; **rotate the registry admin credential now**
  (it is in the rotation list, doc 02 #9).
- Production deploys reference **immutable digests**, never mutable `latest`.

## 1c. Backup exposure (treat as potentially compromised)

- Establish whether backup credentials were reachable from the compromise,
  whether recovery points were modified/deleted, whether the destination
  allows overwriting, and whether it is independently secured.
- Introduce **object-locked / offsite immutable retention**.
- First restore test happens on a **clean isolated VPS**, never into live
  prod (doc 06 §6).

## 1d. Durable, per-service egress policy (survives recreation)

Host-managed, applied automatically to new containers (label-keyed), not a
netns rule that a recreate wipes:

| Service | Outbound policy |
|---|---|
| Console | explicitly approved destinations only |
| API | required DBs, integrations, services |
| PostgreSQL | no general internet |
| InstantDB | required app communication |
| Stalwart | approved mail delivery + DNS |
| Backup agent | approved backup destination |
| Deployment agent | approved registries + git provider |

Per-service — one shared policy for all apps is explicitly not acceptable.

## 2. Security & Integrity Engine responsibilities

| Component | Responsibility |
|---|---|
| Image integrity | Verify deployed image digests against the approved set |
| Build provenance | Link every production image to a verified source commit + tree hash + base-image digest (`.provenance` sidecar) |
| Runtime integrity | Detect unexpected processes / filesystem modifications in running containers |
| Container isolation | Minimal capabilities, no docker.sock except the deploy engine, no privileged mounts, per-container network policy |
| Egress management | Explicit outbound allow-lists per container; deny-by-default for app containers |
| Secret management | Centralized store, controlled rotation, key-versioning for data-at-rest keys |
| Audit system | Audit Docker + host + deployment ops (auditd on docker.sock, structured logs) |
| Incident response | Containment, evidence preservation, recovery runbooks |
| Recovery verification | Prove a restored environment is trustworthy (digest + marker + data checks) before re-serving |

## 3. Deployment security gate (the key new control)

**No image reaches production simply because it builds successfully.** An
image is deployable only when a `.provenance` sidecar (built alongside it)
passes every check, verified at deploy time:

1. **Source verification** — image built from a pinned Git commit; tree hash
   recorded.
2. **Dependency audit** — lockfile + install used `--ignore-scripts`; SBOM
   generated; no newly-tampered packages.
3. **Image scan** — (a) final container filesystem; (b) **every layer** +
   `docker history`; (c) diff against the previous approved image (unexpected
   executables/binaries, new or re-enabled lifecycle scripts, startup-script
   changes); (d) base-image digest verification. Marker checks (incl. the
   incident's IoCs: `RCE_RES`, `/tmp/.n`, `scan_node`, `roll_2026*`) are a
   floor, not proof — **absence of known markers does not prove an image is
   clean.**
4. **Provenance check** — base-image digest + build digest match the approved
   values; recorded + signed.
5. **Runtime config check** — capabilities, mounts, docker.sock policy, and
   egress policy match the allow-list before the router is pointed at it.

Only when all five pass does the image get its `:latest`/active tag and the
traefik route. This is the concrete "security gate" — build success is
necessary but no longer sufficient.

## 4. Implementation phases

- **P0 (this incident):** remove docker.sock from the dashboard; enforce
  durable egress on app containers; pin + verify the clean console image
  digest; deploy the gate as a manual checklist first.
- **P1:** automate the gate as a deploy-time verifier (reads `.provenance`,
  runs the 5 checks, blocks promotion on failure). Stand up the three
  controllers as separate systemd units.
- **P2:** SBOM generation in the build, image-signing (sigstore/cosign),
  runtime-integrity agent, secret rotation automation, backup-restore drill
  on a schedule.
