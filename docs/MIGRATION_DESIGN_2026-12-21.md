# M7 — Versioned Encrypted Migration Package & Platform Self-Check

Design (not yet implemented). Builds on the P0 installable work and the
existing `PlatformBackupService`. Grounded in `PERSISTENT_DATA_INVENTORY.md`
(§1–§14) and `ARCHITECTURAL_GAPS.md` §3.3. Read with those two.

## 1. The gap this closes

Today "VPS migration" has no supported path. The only automated backup —
`PlatformBackupService` (daily 02:00 UTC, `pg_dump -Fc` → gzip → AES-256-GCM
+ PBKDF2 → S3 `backups-platform`, 30-day retention, weekly restore-verify
via a scratch DB) — covers **the control-plane `fidscript` database only**
(verified: `runPgDump` dumps `admin.database`, i.e. `fidscript`). Everything
else in the inventory is unbacked:

| Inventory § | Component | Class | Backed up today? |
|---|---|---|---|
| 1 | main Postgres: `fidscript` (1.77GB, platform state + encrypted secrets) | PRECIOUS | ✅ control-plane only |
| 1 | 11 × `proj_*` customer DBs | PRECIOUS | ❌ |
| 2 | pgbouncer userlist (SCRAM verifier, host file) | CRITICAL | ❌ |
| 5 | MinIO `fidscript_minio` (~995MB incl. `backups-platform` + customer assets) | PRECIOUS | ❌ (the backup store itself is unbacked) |
| 6 | Stalwart mail `fidscript_stalwart` | PRECIOUS (top) | ❌ |
| 7 | edge functions `fidscript_functions` (10.9MB) | PRECIOUS | ❌ |
| 8 | app-runtime registry + htpasswd | CRITICAL | ❌ |
| 10 | Instant `self-hosting_backend-db` (439MB, all Instant apps) | PRECIOUS (top) | ✅ offsite (age→B2) — separate job |
| 11 | WhatsApp/Evolution postgres (4 instances / 1,682 chats) | PRECIOUS (top) | ❌ |
| 12 | npm registry `/opt/nextmavens-registry` (1.1GB, on host fs not a volume) | PRECIOUS | ❌ |
| 13 | secrets dir `installer/docker/secrets/` (34 files) + `.env` | CRITICAL | ❌ (by design; must be carried, not regenerated) |

The one line: **a VPS move without data loss needs a single encrypted package
that carries every PRECIOUS + CRITICAL row above, taken as one consistent
snapshot, with a manifest that lets a target host verify it before it trusts
it.** That is M7.

## 2. The migration package (what's inside)

One tarball, one GPG/AES envelope, one manifest. Contents = the PRECIOUS +
CRITICAL rows, each captured by the only correct method:

| Captured item | Method | Why |
|---|---|---|
| `fidscript` + all `proj_*` DBs | `pg_dumpall --clean --if-exists` (or per-DB `-Fc`) taken **while writes are quiesced** | one cluster; a logical dump of everything avoids WAL/replication coupling |
| Stalwart `fidscript_stalwart` | `docker run --rm -v fidscript_stalwart:/d -v out:/o alpine tar czf /o/stalwart.tar.gz -C /d .` (container stopped or `--volume` cp) | mail + DKIM keys are not regenerable |
| `fidscript_functions` | volume → tar | deployed function handlers |
| MinIO `fidscript_minio` | `mc mirror` (bucket-by-bucket, so `backups-platform` + customer assets move) | objects, not raw bytes |
| Evolution/WhatsApp postgres | `pg_dumpall` of that cluster | chats/instances |
| Instant `self-hosting_backend-db` | its existing offsite age→B2 job (reuse) | already solved; the package *references* it rather than re-dumping |
| app-runtime registry + htpasswd | volume tar + the secret file | manifest-only registry would be useless without auth material |
| npm registry `/opt/nextmavens-registry` | tar (host fs) | scoped packages |
| pgbouncer userlist + secrets dir + `.env` | **copy into the package, encrypted, attested** | the CRITICAL rows; never in git, must move with the data |

Everything else (Redis cache, NATS state, orphaned observability volumes,
build cache) is **deliberately excluded** — regenerable or disposable
(`PERSISTENT_DATA_INVENTORY` §3/§4/§14, `ARCHITECTURAL_GAPS` §3.6).

### 2.1 `manifest.json` (the trust boundary)

```jsonc
{
  "package": "fidscript-platform-migration",
  "spec_version": 1,
  "created_at": "<rfc3339>",
  "source": {
    "host_id": "<fingerprint: uname -m + arch + hostname hash>",
    "platform_version": "1.0.0",          // from VERSION
    "git_commit": "<sha of the running /opt checkout>",
    "component_versions": { "api": "...", "stalwart": "v0.16.10", "instant": "...", "evolution": "..." }
  },
  "components": [
    // one entry per §2 row:
    {
      "id": "postgres-all", "class": "PRECIOUS",
      "file": "postgres/pg_all.dump.gz", "sha256": "...", "bytes": 123,
      "databases": ["fidscript", "proj_..._default", "..."],  // names, not data
      "captured_at": "<rfc3339>"
    }
  ],
  "secrets_attestation": {
    "included": true,
    "files": ["installer/docker/secrets/* (34)", "installer/docker/.env"],
    "encryption": "AES-256-GCM + PBKDF2 (same KDF as PlatformBackupService)",
    "note": "secrets move encrypted inside this package; the package password is NOT the platform password"
  },
  "excluded": [ "redis", "nats", "observability-orphan-volumes", "build-cache" ],
  "checksums_total_sha256": "..."
}
```

The manifest is what `fidscript migrate verify` checks on the target host:
every `sha256` matches, every PRECIOUS row present, `component_versions`
compatible with the target's, secrets attestation intact. A mismatch =
refuse to import (fail-loud, per the platform's standing rule).

## 3. Consistent snapshot (the hard part)

A migration package is only valid if it is internally consistent — no row in
`fidscript.projects` pointing at a `proj_*` DB that was dumped mid-write.
Procedure (one coordinated pass, ~minutes of maintenance):

1. **Quiesce writers.** `fidscript migrate export` first calls the API:
   pause the deployment queue + build workers (the queue service already has
   a stop/pause verb), put the console in read-only for new writes if needed.
   Rationale: the data is most consistent when no deployment is mid-cutover.
2. **DB quiesce + dump.** `pg_dumpall` of both Postgres clusters (main +
   Instant is referenced, Evolution) with `--clean --if-exists`. Postgres
   gives a consistent snapshot at `BEGIN TRANSACTION` internally; the quiesce
   just bounds the inconsistency window to ~0.
3. **Volume captures.** Stalwart / functions / registry / npm / minio tar
   (minio via `mc mirror` so it's object-consistent). Stalwart capture is the
   one that most wants the mail pipeline quiet — do it during the same window.
4. **Secrets + pgbouncer userlist** copied into the staging dir, then the
   whole staging dir is tar'd.
5. **Encrypt + checksum.** AES-256-GCM envelope (PBKDF2-derived key from a
   package password — distinct from, and not derived from, any platform
   credential), per-file SHA-256 into `manifest.json`, total checksum.
6. **Attest + record.** Write the manifest, `shasum -c` self-check, emit the
   package to S3/offsite (same B2/age path Instant already uses) with a
   retention window.

Target-side: `fidscript migrate import` reads the manifest, re-verifies
every checksum **before** touching anything, restores in dependency order
(postgres → stalwart → functions → registry → minio → secrets), then runs
`fidscript doctor` to confirm the fleet is coherent before declaring the move
complete. Rollback = the *old* host was left untouched (the export is
read-only against source); the new host can be torn down if verify fails.

## 4. CLI surface (extend `apps/cli` — no new CLI, per spec rule 4)

| Command | Model | Status |
|---|---|---|
| `fidscript update` | client → discovers the platform release tag (M6 release channel) | ✅ wired in M6 |
| `fidscript status` | host-local: version pin, compose parse, fleet running | new (read-only) |
| `fidscript doctor` | host-local: the drift checklist below + "migration ready?" | new (read-only) |
| `fidscript backup` | calls `admin/platform-backup` (control-plane) | exists (API) |
| `fidscript restore` | `scripts/decrypt-backup.mjs` (control-plane) | exists |
| `fidscript migrate export` | §3 procedure → encrypted package | new |
| `fidscript migrate import` | verify-first restore on target | new |
| `fidscript migrate verify` | manifest/checksum/component-compat report | new |

`doctor` and `status` are **host-local and read-only** — they run on the
install machine, shell out to `docker`/`git`/`fs`, and make **no** platform
change. That is the safe, testable first build (below).

## 5. `fidscript doctor` — the concrete drift checklist

Each check returns ok / warn / fail; `doctor` ends with a single line
`Migration ready: YES | NO (n blockers)` where any `fail` is a blocker.

1. **Install reproducible** — the P0 files exist in the checkout:
   `installer/docker/acme-wildcard/`, `installer/config/{nats-server.conf,
   services.tsv, stalwart/config.json}`, and the compose has no absolute
   `/home/…` build context. (Exactly the three blockers this P0 removed.)
2. **Checkout pinned** — `git describe --tags`/HEAD resolves to a release
   tag, not an unpinned shallow `main`; report the commit + `VERSION`.
3. **Fleet coherent** — `docker ps` on the `fidscript` project: no container
   in `(restarting)`/error-loop; the 3 ad-hoc traefik containers
   (`tc`/`brave_joliot`/`lucid_mclean`) are flagged as squatters on
   180/1443 if present.
4. **Images versioned** — flag any core platform image tagged `:latest`
   (unpinned = drift-prone).
5. **Backup recency + coverage** — newest `backups-platform` dump age;
   report the §1 coverage gap (`proj_*`, stalwart, functions, evolution,
   minio, registry, secrets) as "no automated backup" until M7 import ships.
6. **Disk headroom** — `docker system df`; warn past the ~85% line this host
   already sits on; call out the orphaned observability volumes
   (prometheus/loki/grafana, LINKS 0) as reclaimable vs restorable.
7. **Secrets present** — the `installer/docker/secrets/` set is complete
   (all 34 names from §13); a missing CRITICAL file = fail.
8. **Domain independence** — the 7 hand-edit files (committed `products.yml`
   routers, static `traefik.yml`, stalwart IP literal `10.0.8.2`, …) report
   which are still hardcoded (the `EXTERNAL_DEPENDENCIES` §domain-scan set).

`doctor --json` emits the machine form (`fidscript migrate` and CI consume it).

## 6. Phasing (what to build, in what order)

- **6a (this step, safe):** implement `fidscript doctor` + `fidscript status`
  (read-only, host-local, §5). Purely additive; no platform or credential
  change; testable on the live host immediately.
- **6b:** `fidscript migrate export/verify` (the §3 snapshot + manifest +
  envelope). Read-only against source. The high-value "can we move the VPS"
  answer.
- **6c:** `fidscript migrate import` (target-side verify-first restore) — the
  piece that needs a throwaway target host to validate before it is trusted.
- **6d:** fold the §1 coverage gaps into the scheduled backup (extend
  `PlatformBackupService` from control-plane to the PRECIOUS rows) so a
  *migration* is never the only copy.

## 7. Explicitly out of scope / not invented here

- No competing CLI (spec rule 4) — everything above is `apps/cli`.
- No Kubernetes (spec rule 15) — single-VPS stays the target.
- Does **not** delete or modify production volumes (spec rule 1); `export`
  is read-only against source, `import` writes only on the destination.
- Does **not** auto-rotate the two now-stolen credentials — that is a
  separate, confirmed, cross-service action (console/Grafana/Stalwart/SMTP
  share the platform admin password; WhatsApp `AUTHENTICATION_API_KEY`). The
  shared admin value was committed to the public repo, then rotated/retired
  (see `CREDENTIAL_ROTATION_RUNBOOK_2026-12-21.md`) — its literal value is
  deliberately not reproduced here.
- Instant data is *referenced* from its existing offsite age→B2 job, not
  re-dumped into the package (avoids two competing copies of the same thing).
