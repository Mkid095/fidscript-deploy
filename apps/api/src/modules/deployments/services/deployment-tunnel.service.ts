import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { PrismaService } from '@/prisma/prisma.service';
import { EventService } from '@/modules/events/event.service';
import { CloudflareZoneService } from '@/modules/domains/providers/cloudflare-zone.service';
import { CloudflareDnsProvider } from '@/modules/domains/providers/cloudflare-platform.service';
import { DnsRecord } from '@/modules/domains/providers/dns-provider.interface';
import { DockerCommandService } from '../runner/docker-command.service';
import { deploymentContainerName } from '../runner/container-name';
import { PlatformHostnamesService } from '@/modules/domains/services/platform-hostnames.service';

/**
 * Publishes a deployment's hosts on the Cloudflare **Tunnel** instead of the
 * VPS-public-IP (orange-cloud) path.
 *
 * The platform's edge was historically "orange-cloud -> VPS public IP ->
 * Traefik -> container". When that inbound path is unavailable the whole web
 * estate goes down with it. The tunnel inverts the dependency: `cloudflared`
 * opens an OUTBOUND connection to Cloudflare's edge, and each hostname is a
 * proxied CNAME to `<tunnel>.cfargotunnel.com`. External traffic then reaches
 * the app regardless of the VPS's public-inbound state.
 *
 * Two Cloudflare objects are kept in lock-step for every deployment host:
 *   - an **ingress** rule  `{host} -> http://{containerIP}:{port}`
 *   - a **proxied CNAME**  `{host} -> {tunnelId}.cfargotunnel.com`
 *
 * ## Safety invariants (2026-12-29 review, P1)
 *
 * - **Serialized.** All ingress read-modify-writes funnel through a single
 *   in-process chain (P3: a shared flock once the bind-mounted lock directory
 *   lands). Concurrent deployments queue, they never interleave.
 * - **Never delete-then-add.** A host whose new origin has not verified keeps
 *   its live ingress entry until the new origin passes the probe gate
 *   (finding 1). A CNAME is only created after its conflicting records are
 *   gone, with the pre-state snapshotted for rollback (finding 3), and
 *   `DNS_CONFIGURED` is claimed only after a read-back verification.
 * - **Deletion is a lifecycle** (findings 2 + P2). The durable
 *   `tunnel_provisioning` registry is the ownership record: "not in the
 *   desired set" is NEVER read as "not owned". Removed domains pass through
 *   REMOVAL_PENDING (ingress entry removed) and REMOVED (CNAME removed) —
 *   the registry row is kept as audit.
 * - **The database is the desired-state authority; Cloudflare is applied
 *   state.** The deployment id is the stable origin identity; container IPs
 *   are resolved at reconciliation time and never stored as identity.
 * - **Active deployment is explicit** (finding 8): `ProjectSettings.
 *   activeDeploymentId` says what is live; "newest SUCCESS" is only the
 *   legacy fallback for projects that predate the pointer.
 * - **Graceful no-op + audit.** Missing tunnel ids or an unreachable
 *   Cloudflare API leave the live config untouched and record FAILED states
 *   instead of failing deployments. Dry-run prints the intended change.
 *
 * This mirrors {@link DeploymentRoutesService} (which owns the Traefik file
 * provider) but for the tunnel. The two coexist during the migration.
 */
@Injectable()
export class DeploymentTunnelService implements OnModuleInit {
  private readonly logger = new Logger(DeploymentTunnelService.name);

  /**
   * In-process ingress read-modify-write mutex. Each `sync()` awaits the
   * previous one's release, so concurrent triggers (two deployments
   * succeeding at once, a domain change racing a success) queue rather than
   * interleave their writes to the shared tunnel config.
   *
   * P3 seam: when `TUNNEL_SHARED_LOCK` is set (bind-mounted lock directory,
   * shared with the host-side reconciliation writer), the write section also
   * takes that kernel-level lock so cross-process writers serialize too.
   */
  private tunnelChain: Promise<unknown> = Promise.resolve();

  constructor(
    private prisma: PrismaService,
    private config: ConfigService,
    private events: EventService,
    private cf: CloudflareZoneService,
    private dns: CloudflareDnsProvider,
    private docker: DockerCommandService,
    private hostnames: PlatformHostnamesService,
  ) {}

  onModuleInit(): void {
    if (!this.enabled()) {
      this.logger.log(
        '[tunnel] Cloudflare Tunnel provisioning disabled on this host ' +
          '(CLOUDFLARE_ACCOUNT_ID / CLOUDFLARE_TUNNEL_ID unset) - deployment hosts stay on the VPS-IP path',
      );
      return;
    }
    // Finding 6: every trigger goes through `trigger()` — a sync failure
    // records durable retry work (FAILED registry rows + event), it never
    // becomes an unhandled rejection.
    this.events.on('domain.added', this.trigger('domain.added'));
    this.events.on('domain.deleted', this.trigger('domain.deleted'));
    this.events.on('domain.routing-repaired', this.trigger('domain.routing-repaired'));
    this.events.on('deployment.tunnel_publish', this.trigger('deployment.tunnel_publish'));
    void this.sync();
  }

  /** Finding 6: the common trigger wrapper — catch, log, record. */
  private trigger(source: string) {
    return (): void => {
      this.sync()
        .then((r) => {
          if (r.failed) {
            this.logger.warn(`[tunnel] sync from ${source} recorded failure: ${r.error ?? 'unknown'}`);
          }
        })
        .catch((err) => {
          // sync() is written to never reject; this is belt-and-braces.
          this.logger.warn(`[tunnel] sync from ${source} rejected (should not happen): ${this.errMsg(err)}`);
          void this.events.emit('deployment.tunnel_sync_failed', null, { source, error: this.errMsg(err) });
        });
    };
  }

  /** The runner token's account + tunnel, as operator-provided env. */
  private enabled(): boolean {
    return Boolean(this.accountId && this.tunnelId);
  }
  private get accountId(): string | undefined {
    return this.config.get<string>('CLOUDFLARE_ACCOUNT_ID');
  }
  private get tunnelId(): string | undefined {
    return this.config.get<string>('CLOUDFLARE_TUNNEL_ID');
  }
  /** The CNAME target every hostname points at. */
  private get tunnelTarget(): string {
    return `${this.tunnelId}.cfargotunnel.com`;
  }
  private get dryRun(): boolean {
    return this.config.get<string>('TUNNEL_DRY_RUN') === 'true';
  }
  /**
   * Finding 4: the deployment containers share one platform network. Pin it
   * explicitly instead of taking "the first IP on any network" — an IP on an
   * unrelated network may not be reachable from the cloudflared runner.
   */
  private get appNetwork(): string {
    return this.config.get<string>('TUNNEL_APP_NETWORK') ?? 'fidscript-app';
  }

  /**
   * P3: the shared kernel lock (a bind-mounted `ingress.lock` file, shared
   * with the host-side resync timer). When set, ingress writes go through
   * the single-writer helper (`apply-reconcile.js` under `flock`) instead of
   * a direct Cloudflare PUT, so two processes can never interleave their
   * read-modify-write cycles. Unset (unit tests, hosts without the mount)
   * falls back to the in-process chain + direct PUT.
   */
  private get sharedLock(): string | undefined {
    return this.config.get<string>('TUNNEL_SHARED_LOCK');
  }
  /** The Cloudflare token file the helper reads (the api's mounted secret). */
  private get cfTokenFile(): string {
    return this.config.get<string>('CLOUDFLARE_API_TOKEN_FILE') ?? '/run/secrets/cf_api_token';
  }

  /**
   * Rebuild the deployment's tunnel routing from the current database.
   *
   * Idempotent, serialized, and — since the P1 review — **never rejects**:
   * a Cloudflare or DNS failure is returned in the result and recorded in
   * the durable registry (retry work), not thrown into an event callback.
   */
  sync(dryRunOverride?: boolean): Promise<{
    changed: boolean;
    deferred: string[];
    removed: string[];
    failed: boolean;
    error?: string;
  }> {
    const run = async (): Promise<{
      changed: boolean;
      deferred: string[];
      removed: string[];
      failed: boolean;
      error?: string;
    }> => {
      if (!this.enabled()) return { changed: false, deferred: [], removed: [], failed: false };
      const dry = dryRunOverride ?? this.dryRun;
      const desired = await this.desiredDeploymentHosts();
      const registry = await this.ownedRegistry();
      const result = await this.applyIngress(desired, registry, dry);
      let removed: string[] = [];
      if (!dry) {
        removed = await this.reconcileDns(desired, registry, result.deferred);
      }
      await this.recordOutcomes(desired, registry, result, removed, dry);
      return { changed: result.changed, deferred: result.deferred, removed, failed: false };
    };
    const job = this.tunnelChain.then(run, run);
    this.tunnelChain = job.catch(() => undefined);
    // Finding 6: the returned promise never rejects; failures are data.
    return job.catch(async (err) => {
      this.logger.error(`[tunnel] sync failed: ${this.errMsg(err)}`);
      try {
        await this.events.emit('deployment.tunnel_sync_failed', null, {
          error: this.errMsg(err),
        });
      } catch {
        // event emission itself failed — the log line above is the record.
      }
      return { changed: false, deferred: [], removed: [] as string[], failed: true, error: this.errMsg(err) };
    });
  }

  // ── desired state (finding 8: explicit active deployment) ───────────────

  /**
   * The (host, zone, origin) pairs the platform owns. The LIVE deployment is
   * the one `ProjectSettings.activeDeploymentId` points at (set by cutover /
   * promotion / rollback — the platform's own answer to "what is serving
   * customers right now"). Projects that predate the pointer fall back to
   * their newest SUCCESS deployment.
   */
  private async desiredDeploymentHosts(): Promise<
    Array<{
      host: string;
      zoneId: string;
      origin: string;
      originOk: boolean;
      deploymentId: string;
      projectId: string;
    }>
  > {
    const active = await this.prisma.projectSettings.findMany({
      where: { activeDeploymentId: { not: null }, project: { deletedAt: null } },
      include: { activeDeployment: { include: { project: true, release: true } } },
    });
    const activeByProject = new Map(active.map((s) => [s.projectId, s.activeDeployment!]));

    const legacy = await this.prisma.deployment.findMany({
      where: {
        status: 'SUCCESS',
        deploymentUrl: { not: null },
        project: { deletedAt: null },
      },
      include: { project: true, release: true },
      orderBy: { createdAt: 'desc' },
    });
    const latest = new Map<string, (typeof legacy)[number]>();
    for (const d of legacy) if (!latest.has(d.projectId)) latest.set(d.projectId, d);

    const deployments: Array<{ id: string; projectId: string; project: { slug: string }; release: { runtimePort?: number | null } | null }> = [];
    for (const [projectId, d] of activeByProject) {
      deployments.push(d);
      latest.delete(projectId); // the pointer wins; no double-publish
    }
    for (const d of latest.values()) deployments.push(d);

    const projectIds = [...new Set(deployments.map((d) => d.projectId))];
    const custom = projectIds.length
      ? await this.prisma.domain.findMany({ where: { projectId: { in: projectIds }, isCustom: true } })
      : [];
    const customByProject = new Map<string, typeof custom>();
    for (const d of custom) {
      const list = customByProject.get(d.projectId) ?? [];
      list.push(d);
      customByProject.set(d.projectId, list);
    }

    const out: Array<{
      host: string;
      zoneId: string;
      origin: string;
      originOk: boolean;
      deploymentId: string;
      projectId: string;
    }> = [];
    for (const deployment of deployments) {
      const port = this.resolvePort(deployment);
      if (!port) continue;
      const container = deploymentContainerName(deployment.project.slug, deployment.id);
      // Finding 4: the IP on the pinned shared network — null when the
      // container is gone or not on that network; the host is then deferred.
      const ip = this.containerIp(container, this.appNetwork);
      // No IP on the pinned network (container not up, not attached, or the
      // network is absent): the host is DEFERRED — it may not vanish, and a
      // missing origin may not replace a live route.
      let originOk = false;
      let origin = '';
      if (ip) {
        origin = `http://${ip}:${port}`;
        // Verify the origin answers BEFORE we point any host at it. A
        // blue-green candidate that has not finished booting must not steal
        // the live route; the live entry (if any) is kept for it.
        originOk = await this.probe(origin);
      } else {
        this.logger.warn(
          `[tunnel] ${deployment.project.slug}: container ${container} has no IP on ${this.appNetwork} - host deferred`,
        );
      }
      const zoneFor = async (host: string): Promise<string> => (await this.cf.getZoneId(host)) ?? '';

      const defaultHost = this.hostnames.defaultHost(deployment.project.slug);
      out.push({
        host: defaultHost,
        zoneId: await zoneFor(defaultHost),
        origin,
        originOk,
        deploymentId: deployment.id,
        projectId: deployment.projectId,
      });
      for (const domain of customByProject.get(deployment.projectId) ?? []) {
        if (!domain.domain) continue;
        const zid = await zoneFor(domain.domain);
        if (!zid) continue;
        for (const host of [domain.domain, `www.${domain.domain}`]) {
          out.push({ host, zoneId: zid, origin, originOk, deploymentId: deployment.id, projectId: deployment.projectId });
        }
      }
    }
    return out;
  }

  /**
   * Finding 2 / P2: the ownership registry. Every host this service has
   * ever published — including hosts whose deletion is in flight — is owned
   * by it. "Not in the desired set" only means "remove it", never
   * "someone else's".
   */
  private async ownedRegistry(): Promise<
    Array<{ host: string; state: string; deploymentId: string | null; projectId: string | null }>
  > {
    try {
      const rows = await this.prisma.tunnelProvisioning.findMany({
        where: { state: { not: 'REMOVED' } },
      });
      return rows.map((r) => ({
        host: r.host,
        state: r.state,
        deploymentId: r.deploymentId,
        projectId: r.projectId,
      }));
    } catch (err) {
      // A missing/unmigrated table (first deploy after the migration) must
      // not break routing: fall back to "owned = desired only" and log it.
      this.logger.warn(`[tunnel] registry read failed (${this.errMsg(err)}) - ownership = desired set only`);
      return [];
    }
  }

  // ── ingress (findings 1 + 7) ─────────────────────────────────────────────

  private async applyIngress(
    desired: Array<{
      host: string;
      zoneId: string;
      origin: string;
      originOk: boolean;
      deploymentId: string;
      projectId: string;
    }>,
    registry: Array<{ host: string; state: string }>,
    dryRun: boolean,
  ): Promise<{ changed: boolean; deferred: string[] }> {
    const current = await this.readConfig();
    if (!current) {
      this.logger.warn('[tunnel] ingress read failed or unconfigured - leaving the live config untouched');
      return { changed: false, deferred: desired.map((d) => d.host) };
    }
    const liveIngress: Array<{ hostname?: string; service: string }> =
      (current.config.ingress as Array<{ hostname?: string; service: string }> | undefined) ?? [];

    const owned = new Set(
      [...desired.map((d) => d.host), ...registry.map((r) => r.host)],
    );
    const removing = new Set(
      registry
        .filter((r) => r.state === 'REMOVAL_PENDING' || r.state === 'REMOVED')
        .map((r) => r.host),
    );
    const deferred = desired.filter((d) => !d.originOk);
    const deferredSet = new Set(deferred.map((d) => d.host));
    const specific = desired
      .filter((d) => d.originOk)
      .map((d) => ({ hostname: d.host, service: d.origin }));

    // P3 single writer: when the shared lock directory is mounted, our write
    // is submitted as desired state to the shared helper, which owns the
    // complete read → merge → write → confirm cycle under the kernel lock
    // (together with the host timer). Deferred hosts are simply not listed —
    // the helper preserves their live entry (finding 1); REMOVAL_PENDING /
    // REMOVED hosts are submitted as `removed` and dropped from preservation
    // (finding 2). Without the lock file (fresh installs) the in-process
    // direct-PUT path below stays the fallback.
    if (!dryRun && this.sharedLock && existsSync(this.sharedLock)) {
      return this.applyIngressViaHelper(specific, removing, deferred.map((d) => d.host));
    }

    // Preserve: platform-static exact entries, the wildcard(s), and the
    // default(s) — each in its own group, in that emission order. Two
    // refinements from the review:
    //   (finding 1) a deferred host we own KEEPS its live entry until the
    //   replacement origin verifies — exclusion from `statics` must not
    //   delete a working route;
    //   (finding 2) hosts in REMOVAL_PENDING are dropped, not preserved.
    const liveByHost = new Map(liveIngress.filter((e) => e.hostname).map((e) => [e.hostname!, e]));
    const statics = liveIngress.filter((e) =>
      e.hostname &&
      !e.hostname.startsWith('*') &&
      !e.service.startsWith('http_status:') &&
      !removing.has(e.hostname) &&
      (!owned.has(e.hostname) || (deferredSet.has(e.hostname) && liveByHost.has(e.hostname))),
    );
    const wildcards = liveIngress.filter((e) => e.hostname?.startsWith('*'));
    const defaults = liveIngress.filter(
      (e) => !e.hostname || e.service.startsWith('http_status:'),
    );
    const nextIngress = [...statics, ...specific, ...wildcards, ...defaults];

    // Finding 7: mutate ONLY config.ingress on the config object we just
    // read — every other field (originRequest, warp-routing, ...) is
    // preserved exactly as Cloudflare returned it.
    const nextConfig = { ...current.config, ingress: nextIngress };
    const before = JSON.stringify(current.config);
    const after = JSON.stringify(nextConfig);
    if (before === after) return { changed: false, deferred: deferred.map((d) => d.host) };

    if (dryRun) {
      this.logger.warn(`[tunnel] DRY RUN - would set ${nextIngress.length} ingress entries:`);
      for (const e of nextIngress) this.logger.warn(`  ${e.hostname ?? '<default>'} -> ${e.service}`);
      this.events.emit('deployment.tunnel_dryrun', null, { entries: nextIngress.length });
      return { changed: false, deferred: deferred.map((d) => d.host) };
    }

    const version = await this.writeConfig(nextConfig);
    this.events.emit('deployment.tunnel_provisioned', null, {
      added: specific.length,
      removed: [...removing].filter((h) => liveByHost.has(h)).length,
      preserved: statics.length + wildcards.length + defaults.length,
      deferred: deferred.map((d) => d.host),
    });
    this.logger.log(
      `[tunnel] ingress v${version ?? '?'}: ${specific.length} deployment host(s) active, ` +
        `${[...removing].filter((h) => liveByHost.has(h)).length} removed, ` +
        `${deferred.length} deferred, ${statics.length} static + ${wildcards.length} wildcard preserved`,
    );
    return { changed: true, deferred: deferred.map((d) => d.host) };
  }

  /**
   * P3: submit our desired ingress state to the shared single-writer helper.
   * The helper (bound into every writer through the `tunnel-lock` directory)
   * reads the live config, merges every writer's latest `desired-*.json`
   * (preserving entries no writer owns and dropping the union of their
   * `removed` lists), writes the whole config object back with only
   * `ingress` changed, re-reads to confirm, and records `applied.json`.
   * It runs under the shared `flock`, so the host timer and this service can
   * never interleave. Any failure here returns "deferred" (durable retry
   * work + FAILED registry rows) instead of rejecting.
   */
  private applyIngressViaHelper(
    specific: Array<{ hostname: string; service: string }>,
    removing: Set<string>,
    deferredHosts: string[],
  ): { changed: boolean; deferred: string[] } {
    const lock = this.sharedLock!;
    const dir = dirname(lock);
    if (!existsSync(lock)) {
      this.logger.warn('[tunnel] shared lock file missing - deferring all hosts until it exists');
      return { changed: false, deferred: deferredHosts };
    }
    // Atomic submit (tmp+rename): a crash between write and run leaves the
    // previous desired state in place, never a half-written one.
    const desiredFile = join(dir, 'desired-api.json');
    const tmp = `${desiredFile}.tmp-${process.pid}`;
    writeFileSync(
      tmp,
      JSON.stringify({
        writer: 'api',
        ts: new Date().toISOString(),
        entries: specific,
        removed: [...removing],
      }),
    );
    renameSync(tmp, desiredFile);

    const proc = spawnSync(
      'flock',
      ['-x', '-w', '45', lock, process.execPath, join(dir, 'apply-reconcile.js'), '--writer', 'api'],
      {
        timeout: 90_000,
        encoding: 'utf8',
        env: { ...process.env, CF_API_TOKEN_FILE: this.cfTokenFile },
      },
    );
    if (proc.status !== 0) {
      const err = (proc.stderr || proc.stdout || `flock rc=${proc.status}`).trim();
      this.logger.error(`[tunnel] shared-writer helper failed: ${err}`);
      return { changed: false, deferred: [...deferredHosts, ...specific.map((e) => e.hostname)] };
    }
    let applied: {
      ok?: boolean;
      noChange?: boolean;
      dryRun?: boolean;
      cfVersion?: number;
      entries?: number;
      error?: string;
    };
    try {
      applied = JSON.parse(readFileSync(join(dir, 'applied.json'), 'utf8'));
    } catch {
      applied = {};
    }
    if (applied.dryRun) {
      this.logger.warn(`[tunnel] shared-writer helper ran in dry-run (${applied.entries} entries) - nothing published`);
      return { changed: false, deferred: deferredHosts };
    }
    if (!applied.ok) {
      this.logger.error(`[tunnel] shared-writer helper reported failure: ${applied.error ?? 'unknown'}`);
      return { changed: false, deferred: [...deferredHosts, ...specific.map((e) => e.hostname)] };
    }
    if (applied.noChange) {
      this.logger.log(`[tunnel] ingress already matches the desired state (v${applied.cfVersion})`);
      return { changed: false, deferred: deferredHosts };
    }
    this.events.emit('deployment.tunnel_provisioned', null, {
      writer: 'helper',
      entries: applied.entries,
      removed: removing.size,
      deferred: deferredHosts,
    });
    this.logger.log(
      `[tunnel] shared-writer helper published v${applied.cfVersion}: ${specific.length} deployment host(s), ` +
        `${removing.size} removed, ${deferredHosts.length} deferred`,
    );
    return { changed: true, deferred: deferredHosts };
  }

  // ── DNS (finding 3: atomic-ish, verified, reversible) ────────────────────

  /**
   * Bring each desired host's DNS to "one proxied CNAME at the tunnel, no
   * web A/AAAA", with the pre-state snapshotted before any destructive step
   * and the result READ BACK before `DNS_CONFIGURED` is claimed. Deferred
   * hosts are skipped so a not-ready candidate never steals its host.
   *
   * Deletions (registry REMOVAL_PENDING) remove our CNAME and confirm.
   */
  private async reconcileDns(
    desired: Array<{ host: string; zoneId: string; originOk: boolean; deploymentId: string; projectId: string }>,
    registry: Array<{ host: string; state: string; deploymentId: string | null; projectId: string | null }>,
    deferred: string[],
  ): Promise<string[]> {
    const deferredSet = new Set(deferred);
    const removed: string[] = [];
    const desiredByHost = new Map(desired.map((d) => [d.host, d]));

    // 1) Removals — a real lifecycle, owned by the registry (finding 2).
    for (const row of registry) {
      if (row.state !== 'REMOVAL_PENDING' || desiredByHost.has(row.host)) continue;
      const d = desiredByHost.get(row.host) ??
        (await this.registryDetail(row.host));
      if (!d?.zoneId) continue;
      try {
        const existing = await this.dns.listRecords({ zoneId: d.zoneId, name: row.host });
        const ours = existing.filter((r) => r.type === 'CNAME' && r.content === this.tunnelTarget);
        for (const r of ours) await this.dns.deleteRecord({ zoneId: d.zoneId, recordId: r.id });
        await this.markRow(row.host, { state: 'REMOVED', removedAt: new Date(), lastError: null });
        this.events.emit('deployment.tunnel_dns', null, { host: row.host, removed: true });
        removed.push(row.host);
      } catch (err) {
        await this.markRow(row.host, {
          state: 'FAILED',
          lastError: `removal DNS step: ${this.errMsg(err)}`,
          errorClass: 'dns_api',
        });
        this.events.emit('deployment.tunnel_dns_failed', null, { host: row.host, error: this.errMsg(err) });
      }
    }

    // 2) Desired hosts (excluding deferred).
    for (const { host, zoneId, deploymentId, projectId } of desired) {
      if (deferredSet.has(host) || !zoneId) continue;
      try {
        const ok = await this.ensureTunnelCname(host, zoneId);
        if (ok) {
          await this.markRow(host, {
            projectId,
            deploymentId,
            state: 'DNS_CONFIGURED',
            desiredDns: this.tunnelTarget,
            lastError: null,
            errorClass: null,
          });
          this.events.emit('deployment.tunnel_dns', null, { host, proxied: true });
          this.logger.log(`[tunnel] ${host} -> proxied CNAME ${this.tunnelTarget} (verified)`);
        } else {
          // The intended record is not actually in place: record it as a
          // partial failure with the snapshot for the next reconciliation.
          await this.markRow(host, {
            projectId,
            deploymentId,
            state: 'FAILED',
            lastError: 'DNS write completed but read-back verification failed',
            errorClass: 'dns_api',
          });
          this.events.emit('deployment.tunnel_dns_failed', null, {
            host,
            error: 'read-back verification failed',
          });
        }
      } catch (err) {
        // A failed DNS write must not take the ingress down or fail the
        // deploy; the pre-state snapshot (taken before the destructive
        // steps) is persisted for rollback/reconciliation, and the next
        // sync retries.
        await this.markRow(host, {
          projectId,
          deploymentId,
          state: 'FAILED',
          lastError: this.errMsg(err),
          errorClass: 'dns_api',
          retryBump: true,
        });
        this.events.emit('deployment.tunnel_dns_failed', null, { host, error: this.errMsg(err) });
      }
    }
    return removed;
  }

  /**
   * One host's DNS to the tunnel: inspect EVERY conflicting record class
   * (A, AAAA, CNAME-any-target), verify target + proxied state, snapshot
   * the pre-state, apply the minimum change, then read back and confirm.
   * Returns false when the intended record is not actually in place.
   */
  private async ensureTunnelCname(host: string, zoneId: string): Promise<boolean> {
    const existing = await this.dns.listRecords({ zoneId, name: host });
    const web = existing.filter((r) => r.type === 'A' || r.type === 'AAAA');
    const cnames = existing.filter((r) => r.type === 'CNAME');
    const ours = cnames.find((r) => r.content === this.tunnelTarget);
    const foreignCnames = cnames.filter((r) => r.content !== this.tunnelTarget);

    // Already exactly right: one proxied CNAME at the tunnel, no web records.
    if (ours && ours.proxied && web.length === 0 && cnames.length === 1) return true;

    // Destructive steps ahead — snapshot the pre-state (finding 3) and
    // WAIT for it: the snapshot must be durable before anything is deleted.
    const preState: DnsRecord[] = existing.filter((r) =>
      web.includes(r) || cnames.includes(r),
    );
    await this.snapshotPreState(host, preState);

    // (a) A/AAAA web records must go (the tunnel CNAME replaces them).
    for (const r of web) await this.dns.deleteRecord({ zoneId, recordId: r.id });

    // (b) Wrong CNAME target(s) — delete before we create ours.
    for (const r of foreignCnames) await this.dns.deleteRecord({ zoneId, recordId: r.id });

    if (ours) {
      if (!ours.proxied) {
        // (c) Correct target but grey-cloud: flip to proxied in place.
        await this.dns.updateRecord({
          recordId: ours.id,
          zoneId,
          type: 'CNAME',
          name: host,
          content: this.tunnelTarget,
          proxied: true,
          ttl: 1,
        });
      }
    } else {
      // (d) No CNAME at all: create the proxied one.
      await this.dns.createRecord({
        zoneId,
        type: 'CNAME',
        name: host,
        content: this.tunnelTarget,
        proxied: true,
        ttl: 1,
      });
    }

    // Read back — "DNS_CONFIGURED" means the intended record is actually
    // there, not that the API said so on the way.
    const after = await this.dns.listRecords({ zoneId, name: host });
    const finalCname = after.find((r) => r.type === 'CNAME' && r.content === this.tunnelTarget);
    const finalWeb = after.filter((r) => r.type === 'A' || r.type === 'AAAA');
    return Boolean(finalCname?.proxied) && finalWeb.length === 0;
  }

  /** Persist the pre-state snapshot on the registry row (best-effort). */
  private async snapshotPreState(host: string, preState: DnsRecord[]): Promise<void> {
    if (preState.length === 0) return;
    try {
      await this.prisma.tunnelProvisioning.update({
        where: { host },
        data: { dnsPrevious: preState as unknown as object },
      });
    } catch {
      // Row may not exist yet (first publish): create it so the snapshot
      // has somewhere to live.
      try {
        await this.prisma.tunnelProvisioning.create({
          data: {
            host,
            state: 'PENDING',
            dnsPrevious: preState as unknown as object,
          },
        });
      } catch {
        this.logger.warn(`[tunnel] could not persist pre-state snapshot for ${host}`);
      }
    }
  }

  private async registryDetail(host: string): Promise<{ zoneId: string } | null> {
    // A REMOVAL_PENDING row without a current desired entry still needs its
    // zone: look it up from the live DNS-independent zone resolver.
    const zoneId = await this.cf.getZoneId(host);
    return zoneId ? { zoneId } : null;
  }

  private async markRow(
    host: string,
    data: {
      state: string;
      projectId?: string;
      deploymentId?: string;
      desiredService?: string;
      desiredDns?: string;
      lastError?: string | null;
      errorClass?: string | null;
      removedAt?: Date;
      retryBump?: boolean;
    },
  ): Promise<void> {
    try {
      const where = { host };
      const update: Record<string, unknown> = {
        state: data.state,
        ...(data.projectId !== undefined ? { projectId: data.projectId } : {}),
        ...(data.deploymentId !== undefined ? { deploymentId: data.deploymentId } : {}),
        ...(data.desiredService !== undefined ? { desiredService: data.desiredService } : {}),
        ...(data.desiredDns !== undefined ? { desiredDns: data.desiredDns } : {}),
        ...(data.lastError !== undefined ? { lastError: data.lastError } : {}),
        ...(data.errorClass !== undefined ? { errorClass: data.errorClass } : {}),
        ...(data.removedAt ? { removedAt: data.removedAt } : {}),
      };
      // `retryCount: { increment }` is update-only syntax — keep it out of
      // the create branch.
      const create = {
        host,
        ...(data.projectId !== undefined ? { projectId: data.projectId } : {}),
        ...(data.deploymentId !== undefined ? { deploymentId: data.deploymentId } : {}),
        ...(data.desiredService !== undefined ? { desiredService: data.desiredService } : {}),
        ...(data.desiredDns !== undefined ? { desiredDns: data.desiredDns } : {}),
        ...(data.lastError !== undefined ? { lastError: data.lastError } : {}),
        ...(data.errorClass !== undefined ? { errorClass: data.errorClass } : {}),
        state: data.state,
        ...(data.retryBump ? { retryCount: 1 } : {}),
      } as never;
      const op = this.prisma.tunnelProvisioning.upsert({
        where,
        update: data.retryBump ? { ...update, retryCount: { increment: 1 } } : update,
        create,
      });
      await op;
    } catch (err) {
      this.logger.warn(`[tunnel] registry write for ${host} failed: ${this.errMsg(err)}`);
    }
  }

  /** Persist the ingress-side outcomes on the registry (P2 bookkeeping). */
  private async recordOutcomes(
    desired: Array<{ host: string; zoneId: string; origin: string; originOk: boolean; deploymentId: string; projectId: string }>,
    registry: Array<{ host: string; state: string; projectId: string | null }>,
    ingress: { changed: boolean; deferred: string[] },
    removed: string[],
    dry: boolean,
  ): Promise<void> {
    if (dry) return;
    const removedSet = new Set(removed);
    const registryHosts = new Set(registry.map((r) => r.host));
    for (const d of desired) {
      if (d.originOk) {
        await this.markRow(d.host, {
          projectId: d.projectId,
          deploymentId: d.deploymentId,
          state: 'TUNNEL_CONFIGURED',
          desiredService: d.origin,
          lastError: null,
          errorClass: null,
        });
      } else if (registryHosts.has(d.host) && !removedSet.has(d.host)) {
        // Deferred: the existing live entry stays; the row waits for the
        // next sync that verifies the origin.
        await this.markRow(d.host, { state: 'PENDING', lastError: `origin not ready: ${d.origin}` });
      }
    }
    // Deletions in flight: the desired set no longer contains the host, but
    // the registry says we own it. "Not in the desired set this round" is
    // NOT "not owned" (a transient Cloudflare/DB failure must never arm a
    // deletion) — the DATABASE is authoritative: only confirmed removals
    // (custom-domain row gone, or no active deployment left for the
    // project) arm REMOVAL_PENDING, and the next sync removes ingress +
    // CNAME and confirms REMOVED.
    const desiredHosts = new Set(desired.map((d) => d.host));
    for (const row of registry) {
      if (row.state === 'REMOVAL_PENDING' || desiredHosts.has(row.host)) continue;
      if (await this.stillOwned(row.host, row)) continue;
      await this.markRow(row.host, {
        state: 'REMOVAL_PENDING',
        lastError: 'left desired set; database confirms the host is no longer owned',
      });
    }
  }

  /**
   * Finding 2 / P2: ownership is a database fact, not a query side-effect.
   * A custom domain is owned while its Domain row exists. A default host
   * (`{slug}.fidscript.com`) is owned while its project still has an
   * active deployment. Anything else is genuinely gone -> removable.
   */
  private async stillOwned(host: string, row: { projectId: string | null }): Promise<boolean> {
    try {
      const custom = await this.prisma.domain.findFirst({ where: { domain: host } });
      if (custom) return true; // the domain row still exists -> still owned
      if (!row.projectId) return false;
      const settings = await this.prisma.projectSettings.findUnique({ where: { projectId: row.projectId } });
      if (!settings?.activeDeploymentId) return false; // no active deployment -> host is dead
      const project = await this.prisma.project.findUnique({ where: { id: row.projectId } });
      return Boolean(project && !project.deletedAt);
    } catch (err) {
      // An error reading the database is NOT a removal signal: keep the route.
      this.logger.warn(`[tunnel] ownership check for ${host} failed (${this.errMsg(err)}) - keeping the route`);
      return true;
    }
  }

  // ── Cloudflare tunnel-config transport (finding 7) ───────────────────────

  /**
   * Read the COMPLETE tunnel configuration object. The writer below mutates
   * only `config.ingress` and writes the whole object back, so unrelated
   * fields (originRequest, warp-routing, ...) survive every publish.
   */
  private async readConfig(): Promise<{ version?: number; config: Record<string, unknown> } | null> {
    try {
      const res = await this.cf.clientRef.get(
        `/accounts/${this.accountId}/cfd_tunnel/${this.tunnelId}/configurations`,
      );
      if (!res.data?.success) return null;
      const cfg = res.data.result?.config;
      return cfg && typeof cfg === 'object' ? { version: res.data.result?.version, config: cfg as Record<string, unknown> } : null;
    } catch (err) {
      this.logger.warn(`[tunnel] could not read tunnel config: ${this.errMsg(err)}`);
      return null;
    }
  }

  private async writeConfig(config: Record<string, unknown>): Promise<number | undefined> {
    const res = await this.cf.clientRef.put(
      `/accounts/${this.accountId}/cfd_tunnel/${this.tunnelId}/configurations`,
      { config },
    );
    if (!res.data?.success) {
      const errs = res.data.errors?.map((e: { message: string }) => e.message).join(', ');
      throw new Error(`Cloudflare ingress write failed: ${errs || 'unknown'}`);
    }
    return res.data.result?.version as number | undefined;
  }

  // ── helpers ──────────────────────────────────────────────────────────────

  private resolvePort(deployment: { release?: { runtimePort?: number | null } | null }): number | null {
    const detected = deployment.release?.runtimePort;
    if (typeof detected === 'number' && detected > 0) return detected;
    const fallback = this.config.get<number>('DEPLOYMENT_DEFAULT_PORT', 3000);
    return fallback > 0 ? fallback : null;
  }

  /**
   * Finding 4: the container's IP on ONE named network — never "any IP".
   * Empty output (container gone / not on the network) is a deferred host,
   * not a fallback.
   */
  private containerIp(name: string, network: string): string | null {
    try {
      const out = this.docker.execDocker([
        'inspect',
        '-f',
        `{{(index .NetworkSettings.Networks "${network}").IPAddress}}`,
        name,
      ]);
      const ip = out.trim();
      return /^\d+\.\d+\.\d+\.\d+$/.test(ip) ? ip : null;
    } catch {
      return null;
    }
  }

  /**
   * Finding 5: origin liveness, strict. No redirect following (a redirect
   * to a different origin must not count as "our deployment is healthy"),
   * a hard 5s timeout, and any sub-500 answer means the runtime is up and
   * routing. (A per-deployment health-path contract is a follow-up; until
   * then the platform cannot require one from arbitrary customer runtimes.)
   */
  private async probe(origin: string): Promise<boolean> {
    try {
      const res = await fetch(origin, {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(5_000),
      });
      return res.status < 500;
    } catch {
      return false;
    }
  }

  /** Safe error message from an `unknown` (catch variables are `unknown`). */
  private errMsg(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
  }
}
