import { Injectable, Logger, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { PrismaService } from '@/prisma/prisma.service';
import type { Deployment } from '@prisma/client';
import { EventService } from '@/modules/events/event.service';
import { DockerCommandService } from './docker-command.service';
import { DockerLifecycleService } from './docker-lifecycle.service';
import { DeploymentRoutesService } from '../services/deployment-routes.service';
import { DeploymentRollbackService } from './deployment-rollback.service';
import { ObservabilityService } from '../services/observability.service';
import { PlatformHostnamesService } from '@/modules/domains/services/platform-hostnames.service';
import { deploymentContainerName } from './container-name';
import { getProfile } from '../types/deployment-profile';
import { recordStage } from './stage-log';

/**
 * DeploymentMonitorService — the blue-green watch window.
 *
 * Promoting is not the end of the story: a version can start healthy and
 * break three minutes later. While the project's verification window runs,
 * the monitor reads three signals about the LIVE version —
 *
 *   1. availability: the live host answers 2xx/3xx (probed from the edge
 *      of the platform, not from inside the container);
 *   2. the 5xx share of the edge's own request log (the requestsOverview
 *      summary, minimum-sample guarded — a verdict on five requests is not
 *      a verdict);
 *   3. the container's own state: restarts and OOM kills since the flip.
 *
 * When the signals break and the project keeps the option open
 * (autoRollback, the predecessor still inside its rollback window), the
 * monitor rolls back: the drained predecessor is `docker start`ed and the
 * names point back at it. A rollback that misses its window falls back to
 * the stored-image redeploy. Either way the bad version is left running
 * for its logs, and the REASON is on the timeline.
 */
@Injectable()
export class DeploymentMonitorService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DeploymentMonitorService.name);
  /** Ticks every 30 s: a 10-minute window is 20 verdicts, which is the
   *  granularity a person would want — not faster (noisy) or slower (late). */
  private static readonly TICK_MS = 30_000;
  /** Three consecutive dead availability probes before the host is called broken:
   *  one blip is not a breach. */
  private static readonly PROBE_STRIKES = 3;

  private readonly monitors = new Map<string, NodeJS.Timeout>();
  /** Consecutive failed availability probes, per deployment. */
  private readonly probeStrikes = new Map<string, number>();
  /** The deployments this process has already rolled back: a tick never
   *  rolls back twice. */
  private readonly rolledBack = new Set<string>();

  constructor(
    private prisma: PrismaService,
    private eventService: EventService,
    private observability: ObservabilityService,
    private routes: DeploymentRoutesService,
    private rollback: DeploymentRollbackService,
    private cmd: DockerCommandService,
    private lifecycle: DockerLifecycleService,
    private hostnames: PlatformHostnamesService,
  ) {}

  onModuleInit() {
    void this.reArm().catch((err) =>
      this.logger.warn(`[monitor] Boot re-arm failed: ${err instanceof Error ? err.message : String(err)}`),
    );
  }

  onModuleDestroy() {
    for (const t of this.monitors.values()) clearInterval(t);
    this.monitors.clear();
  }

  /**
   * Start (or restart, after a process death) the watch for a just-promoted
   * deployment. Idempotent: one interval per deployment, and the ticks
   * themselves are stateless reads, so a double arm is harmless.
   */
  arm(deploymentId: string): void {
    if (this.monitors.has(deploymentId)) return;
    const timer = setInterval(
      () => {
        this.tick(deploymentId).catch((err) =>
          this.logger.warn(
            `[monitor] tick for ${deploymentId} failed: ${err instanceof Error ? err.message : String(err)}`,
          ),
        );
      },
      DeploymentMonitorService.TICK_MS,
    );
    if (typeof timer.unref === 'function') timer.unref();
    this.monitors.set(deploymentId, timer);
  }

  private disarm(deploymentId: string): void {
    const t = this.monitors.get(deploymentId);
    if (t) clearInterval(t);
    this.monitors.delete(deploymentId);
    this.probeStrikes.delete(deploymentId);
  }

  /**
   * Boot re-arm: a restart loses the in-memory intervals, but a promotion
   * that happened less than a window ago is still inside its watch. Find
   * those rows and arm them again — the window runs from the promotion,
   * not from the process.
   */
  private async reArm(): Promise<void> {
    const candidates = await this.prisma.deployment.findMany({
      where: { status: 'SUCCESS', completedAt: { not: null } },
      select: {
        id: true,
        projectId: true,
        completedAt: true,
        project: { select: { type: true, slug: true } },
      },
    });
    const now = Date.now();
    for (const d of candidates) {
      if (!d.completedAt) continue;
      const cfg = await this.prisma.buildConfig.findUnique({ where: { projectId: d.projectId } });
      if ((cfg?.strategy ?? 'recreate') !== 'blue_green') continue;
      if (!cfg?.autoRollback) continue;
      const windowMs = (cfg.verificationWindowSeconds ?? 600) * 1000;
      if (now - d.completedAt.getTime() >= windowMs) continue;
      this.logger.log(`[monitor] Re-arming the watch for ${d.id} (inside its window after a restart)`);
      this.arm(d.id);
    }
  }

  /** One verdict: read the three signals, and act on a breach. */
  private async tick(deploymentId: string): Promise<void> {
    const deployment = await this.prisma.deployment.findUnique({
      where: { id: deploymentId },
      include: { release: true, project: { select: { id: true, type: true, slug: true, lastDeployedCommit: true } } },
    });
    if (!deployment || !deployment.project) return this.disarm(deploymentId);

    const cfg = await this.prisma.buildConfig.findUnique({ where: { projectId: deployment.projectId } });
    if ((cfg?.strategy ?? 'recreate') !== 'blue_green') return this.disarm(deploymentId);

    // The window runs from the promotion. Elapsed — the version survived its
    // watch: record it and stop.
    const windowSec = cfg?.verificationWindowSeconds ?? 600;
    const promotedAt = deployment.completedAt ?? deployment.createdAt;
    if (Date.now() - promotedAt.getTime() >= windowSec * 1000) {
      await recordStage(this.prisma, deploymentId, 'verified', `Watch window complete: the version survived ${windowSec}s of production traffic`);
      await this.eventService.emit(
        'deployments.deployment.verified',
        deployment.projectId,
        { deploymentId, survivalSeconds: windowSec },
        { resourceType: 'deployment', resourceId: deploymentId },
      );
      return this.disarm(deploymentId);
    }
    if (!cfg?.autoRollback) return; // watching, but the project chose not to act

    const containerName = deploymentContainerName(deployment.project.slug, deploymentId);
    const profile = getProfile(deployment.project.type || 'DOCKER');

    // Signal 3 — the container's own state since the flip: a version that
    // has restarted or OOM-killed is broken, full stop.
    let restarts = 0;
    let oomKilled = false;
    try {
      const out = this.cmd
        .exec(`docker inspect -f '{{.RestartCount}} {{.State.OOMKilled}}' ${containerName} 2>/dev/null`)
        .trim()
        .split(/\s+/);
      restarts = Number(out[0]) || 0;
      oomKilled = out[1] === 'true';
    } catch {
      /* the container may have been taken by the GC — the signals below still run */
    }

    // Signal 2 — the 5xx share of the live host's own traffic, minimum-sample
    // guarded: a verdict needs enough requests to be meaningful.
    const overview = await this.observability.requestsOverview(
      deployment.projectId,
      Math.max(1, Math.ceil(windowSec / 60)),
    );
    const total = overview.total;
    const fiveXx = overview.byStatus['5xx'] ?? 0;
    const minSamples = cfg?.verificationMinSamples ?? 20;
    const errorRatePct = cfg?.verificationErrorRatePct ?? 10;
    const fiveXxPct = total > 0 ? (fiveXx / total) * 100 : 0;
    const errorBreach = total >= minSamples && fiveXxPct >= errorRatePct;

    // Signal 1 — availability: the live host answers. Three strikes, then
    // the host is called broken even when the edge log is quiet (an app
    // can break with nobody's requests arriving).
    let alive = !profile.requiresRoute;
    if (profile.requiresRoute) {
      alive = this.probeAvailability(deployment.project.slug);
      const strikes = this.probeStrikes.get(deploymentId) ?? 0;
      this.probeStrikes.set(
        deploymentId,
        alive ? 0 : strikes + 1,
      );
    }
    const availabilityBreach =
      profile.requiresRoute && (this.probeStrikes.get(deploymentId) ?? 0) >= DeploymentMonitorService.PROBE_STRIKES;

    if (!errorBreach && !availabilityBreach && restarts === 0 && !oomKilled) return;
    if (this.rolledBack.has(deploymentId)) return; // already acted this process

    this.rolledBack.add(deploymentId);
    const reason = [
      errorBreach && `5xx share ${fiveXxPct.toFixed(1)}% (≥ ${errorRatePct}%) over ${total} requests`,
      availabilityBreach && 'the live host stopped answering its probes',
      restarts > 0 && `the container restarted ${restarts} time(s) after promotion`,
      oomKilled && 'the container was OOM-killed after promotion',
    ]
      .filter(Boolean)
      .join('; ');
    this.logger.log(`[monitor] ${deploymentId} broke in production: ${reason} — rolling back`);

    await this.autoRollback(deployment, cfg, reason);
  }

  /**
   * The automatic rollback. The fast path needs the drained predecessor to
   * still be inside its rollback window: then it is a `docker start` of the
   * stopped container — no image, no build. When the window has closed, the
   * stored-image redeploy stands in: the same destination, one step slower.
   */
  private async autoRollback(
    deployment: Deployment & {
      project: { id: string; type: string | null; slug: string; lastDeployedCommit: string | null };
    },
    cfg: { autoRollback?: boolean; rollbackWindowMinutes?: number } | null,
    reason: string,
  ): Promise<void> {
    const { projectId } = deployment;
    // The predecessor: the SUCCESS that stood where this one now stands.
    const predecessor = await this.prisma.deployment.findFirst({
      where: {
        projectId,
        status: 'SUCCESS',
        id: { not: deployment.id },
        createdAt: { lt: deployment.createdAt },
      },
      orderBy: { createdAt: 'desc' },
      include: { release: true },
    });

    let fast = false;
    if (predecessor) {
      const windowMs = (cfg?.rollbackWindowMinutes ?? 30) * 60_000;
      // The fast path's precondition: the drained predecessor is still
      // there, inside its window. A predecessor that was never drained
      // (a recreate deployment, or an old one) has no retiredAt and its
      // container is already gone — only the stored image stands in for it.
      const retiredInWindow =
        predecessor.retiredAt !== null &&
        Date.now() - predecessor.retiredAt.getTime() <= windowMs;
      const containerName = deploymentContainerName(deployment.project.slug, predecessor.id);
      const containerThere =
        retiredInWindow &&
        this.containerExists(containerName) &&
        !this.cmd.containerRunning(containerName);
      if (retiredInWindow && containerThere) {
        // The fast path: the predecessor is the stopped, tagged container.
        // Start it FIRST — the names may only follow a predecessor that
        // is actually running — and then the names follow the database the
        // way every other success's names do.
        fast = true;
        this.logger.log(`[monitor] Fast rollback: starting the retained predecessor ${containerName}`);
        try {
          await this.lifecycle.start(containerName);
        } catch (err) {
          this.logger.warn(
            `[monitor] Starting ${containerName} failed — falling back to the stored image: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
          fast = false;
        }
      }
    }

    if (fast) {
      // The destination is settled; the bad version's record must say why.
      // Stopping it (not removing) keeps its logs for debugging — the GC
      // takes the stopped container after its own sweep rules, and Loki
      // keeps the full stream either way.
      const predecessorId = predecessor!.id;
      await this.prisma.domain.updateMany({
        where: { projectId, deploymentId: { not: predecessorId } },
        data: { deploymentId: predecessorId },
      });
      await this.routes.sync();
      // P3: rollback moved production to the predecessor's container —
      // re-publish the tunnel hosts so the ingress follows it.
      this.eventService.emit('deployment.tunnel_publish', null, { deploymentId: predecessorId, source: 'rollback' });
      if (predecessor!.release?.commitSha) {
        await this.prisma.project.update({
          where: { id: projectId },
          data: { lastDeployedCommit: predecessor!.release!.commitSha },
        });
      }
      await this.prisma.deployment.update({
        where: { id: deployment.id },
        data: { status: 'FAILED', failureReason: `Automatic rollback: ${reason}` },
      });
      await recordStage(this.prisma, deployment.id, 'rolled-back', `Automatic rollback: ${reason}`);
      try {
        const bad = deploymentContainerName(deployment.project.slug, deployment.id);
        await this.lifecycle.stop(bad);
      } catch { /* already gone */ }
    } else if (predecessor) {
      // The slow path: the stored-image redeploy. It creates its own
      // history row, points the names at it, and records the target as
      // ROLLED_BACK itself — it reads the target as SUCCESS, so it runs
      // BEFORE the bad row is marked.
      await this.rollback.rollbackToPreviousImage(deployment.id, '', predecessor.id).catch((err) =>
        this.logger.warn(
          `[monitor] Stored-image rollback failed: ${err instanceof Error ? err.message : String(err)}`,
        ),
      );
      try {
        const bad = deploymentContainerName(deployment.project.slug, deployment.id);
        await this.lifecycle.stop(bad);
      } catch { /* already gone */ }
    }

    await this.eventService.emit(
      'deployments.deployment.rolled_back',
      projectId,
      {
        deploymentId: deployment.id,
        rollbackDeploymentId: predecessor?.id ?? null,
        auto: true,
        fast,
        reason,
      },
      { resourceType: 'deployment', resourceId: deployment.id },
    );
    this.logger.log(`[monitor] ${deployment.id} rolled back (${fast ? 'fast path' : 'stored image'}) — ${reason}`);
  }

  /** One availability probe of the live host, from the platform's edge. */
  private probeAvailability(slug: string): boolean {
    const host = this.hostnames.defaultHost(slug);
    try {
      const code = this.cmd
        .exec(`curl -sk -o /dev/null -w '%{http_code}' --max-time 5 https://${host}/ 2>/dev/null || true`)
        .trim();
      return code.startsWith('2') || code.startsWith('3');
    } catch {
      return false;
    }
  }

  private containerExists(name: string): boolean {
    try {
      return (
        this.cmd.exec(`docker inspect ${name} 2>/dev/null`) !== '' &&
        !this.cmd.exec(`docker inspect -f '{{.State.Status}}' ${name} 2>/dev/null || echo missing`).trim().includes('missing')
      );
    } catch {
      return false;
    }
  }
}
