# Clean-Host Rebuild & Trust Re-Establishment

A clean console image does **not** establish a clean host. This is the plan
for the case where the existing host cannot be trusted (or is simply the
worst place to run a production recovery, given the 67–77% CPU steal).

## 1. Can the existing host be trusted?

Current answer: **partially.**
- Proven clean: host crons, systemd units, `ld.so.preload`, shell profiles,
  docker-group membership, privileged containers (none), outbound conns
  (only expected).
- **Unresolved:**
  - whether a host-resident agent exists that can reach the docker daemon
    (the `/tmp/.n` re-push is explainable by the in-image backdoor alone,
    but a host vector has not been affirmatively excluded);
  - whether pre-reboot (17:06) SSH sessions/journal rotated away;
  - whether the **build chain** (this host or CI) was where the image was
    poisoned — if the attacker poisoned the build, the host's tooling
    (pnpm store, BuildKit cache, registry) may carry it;
  - the internal registry (unauthenticated over 5 /16s, admin basic-auth on
    host FS) is a standing supply-chain surface.
- Rule of thumb: if any of the above stays unresolved, **rebuild; don't
  clean.**

## 2. When to rebuild vs clean

Rebuild (preferred here): host had untrusted root-level access, the build
chain is suspect, CPU steal is chronic, or any forensic question is open.
Clean-in-place is only acceptable when: no host-level access found, build
chain proven clean, and a trusted OS baseline can be re-established without
carrying over state.

## 3. Clean OS baseline (new VPS)

- Provider/region per `04` sizing (≥4 dedicated vCPU, 16–24 GB, 300–500 GB
  SSD, independent backup storage).
- Fresh OS from provider image; **do not** clone/migrate the old disk.
- Hostname + inventory recorded; time/NTP synced; auditd enabled from the
  start (rules incl. `/var/run/docker.sock`).
- SSH: key-only, named admin identities, no root key-login; per-IP
  firewall allow-list; no world-reachable 22.
- No build caches, pnpm stores, or images copied from the old host.

## 4. Docker + networking rebuild

- Fresh docker install; daemon.json minimal (log limits only); **no
  insecure-registries on host** — replace with a single authenticated,
  TLS-internal registry, or signed-pull from an external registry.
- Networks: one platform net (infra), per-project app nets as today, but
  app containers get **no** docker.sock; only the (future) deployment agent
  gets a scoped docker API.
- Egress: host firewall with per-label outbound policy from day one (doc 05
  §2) — app containers deny-by-default, allow-lists per service.

## 5. New secrets

- Generated on the trusted workstation, written only to the new host's
  secret store; old values revoked at issuers (doc 02 order).
- `ENCRYPTION_KEY`: ship the key-versioning scheme first; old key read-only
  for re-encryption until all data migrated + verified.

## 6. Restoring data (DB + mail)

- Restore from the **newest known-good** backup taken *before* the
  compromise window, into an **isolated scratch instance** first:
  - Postgres: `pg_restore` to scratch, row-count + checksum spot-checks vs
    the pre-incident baseline; verify no unexpected accounts/roles.
  - Stalwart: restore mail stores into a scratch Stalwart; verify account
    integrity + no foreign accounts.
  - Instant: plane restore + data probe (rules table, one read per project).
- Only after the isolated restore verifies, point production at it.
- Backups: introduce **object-locked/offsite** retention; restore drill is a
  standing control (doc 05 backup controller).

## 7. Verifying application integrity

- All app images rebuilt from the verified commit on the new host; digest
  pinned; deploy-security-gate checks (doc 05 §3) mandatory.
- Scan: final FS **and** all layers + history + diff vs last approved image
  (doc 05 §3, layer inspection requirement).
- Runtime: security controller flags unexpected processes (IoC set from
  doc 01) on every container.

## 8. Phased reintroduction

1. Infra only (DB, mail, registry, API) + internal health probes.
2. One customer app (soostori) — watch data + cutover path.
3. Remaining apps (autoxmove, cerenity, gmad, next-mavens, whatsapp).
4. Console/dashboard last, once its image + egress + (no-socket) config are
   verified.

## 9. Monitoring old vs new

- Old host: keep up **read-only** for forensics; auditd + scanner-watch
  still logging; no prod traffic; no backups written from it.
- New host: full telemetry (CPU steal, load, latency) from day one so the
  provider-overcommit issue is provably gone before cut-over.
- Cut-over window: DNS/traefik switch + verify + rollback path to old
  (frozen) host for N days.

## 10. Retiring the old host

- After N days clean: revoke its external identity (old IP allow-lists,
  provider console creds, any saved deployment creds).
- Preserve disk image + `/var/log` + auditd archives for the record; then
  terminate.
