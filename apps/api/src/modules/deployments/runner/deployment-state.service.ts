import { Injectable, Logger, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { EventService } from '@/modules/events/event.service';
import { PrismaService } from '@/prisma/prisma.service';
import { CryptoService } from '@/modules/crypto/crypto.service';
import { BuildRunnerService, CANCELLED_AT_BOUNDARY } from './build-runner.service';
import { BuildProviderFactory } from '../providers/build-provider.factory';
import { DeploymentRoutesService } from '../services/deployment-routes.service';
import { DockerLifecycleService } from './docker-lifecycle.service';
import { UserGithubService } from '@/modules/app-auth/services/user-github.service';
import { BuildConcurrencyService } from './build-concurrency.service';
import { InstantAppConfigService } from '@/modules/instant/services/instant-app-config.service';
import { scrubSecrets } from './scrub-secrets';
import { classifyFailure } from './failure-classifier';
import { DomainReconciliationQueueService } from '@/modules/domains/services/domain-reconciliation-queue.service';
import { ProjectBuildEnvService } from '@/modules/projects/services/project-build-env.service';
import { DockerCommandService } from './docker-command.service';
import { DeploymentVerificationService } from './deployment-verification.service';
import { DeploymentPromotionService } from './deployment-promotion.service';
import { DeploymentMonitorService } from './deployment-monitor.service';
import { DeploymentResourceGuardService } from './deployment-resource-guard.service';
import { PlatformHostnamesService } from '@/modules/domains/services/platform-hostnames.service';
import { deploymentContainerName } from './container-name';
import { getProfile } from '../types/deployment-profile';
import { redactReport } from '../env/types';
import type { EnvGateMode, EnvRequirement } from '../env/types';
import type { Prisma } from '@prisma/client';
import { recordStage } from './stage-log';

/**
 * The execution lease: while a process drives a build it owns the lane,
 * and it says so in the database, not just in memory. The lane row keeps
 * the deadline (this + LANE_LEASE_MS, renewed every minute while the build
 * runs) and the driver's name. The waker and the watchdog read those two
 * fields: a lane whose lease is still in the future is a live build and is
 * left alone; a lane whose lease has lapsed is a crash, and its occupant
 * is re-driven instead of being left — or failed — in place.
 */
const LANE_LEASE_MS = 5 * 60 * 1000;
const LANE_LEASE_RENEW_MS = 60 * 1000;
const WATCH_INTERVAL_MS = 5 * 60 * 1000;

@Injectable()
export class DeploymentStateService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DeploymentStateService.name);
  private watchdog: NodeJS.Timeout | null = null;
  /**
   * The scheduler's own heartbeat, in memory: the last tick that ran, the
   * one due next, and whether the last run ended clean. A scheduler that
   * has never ticked since boot says "not yet", not "broken" — broken is
   * a tick that failed twice in a row.
   */
  private lastWatchAt: Date | null = null;
  private nextWatchAt: Date | null = null;
  private watchFailureStreak = 0;
  /**
   * The deployment ids whose build loop is running in THIS process, right
   * now. The watchdog and the waker both re-drive rows by their database
   * state, and a row that is healthy and in progress looks exactly like a
   * row that died: the only thing that tells the two apart is whether the
   * process is still holding the build. It is the in-memory half of the
   * lane's own bookkeeping — the database says where a build stands, this
   * says whether a build is standing anywhere at all.
   */
  private readonly inFlight = new Set<string>();

  constructor(
    private eventService: EventService,
    private prisma: PrismaService,
    private buildRunner: BuildRunnerService,
    private cryptoService: CryptoService,
    private buildProviderFactory: BuildProviderFactory,
    private routes: DeploymentRoutesService,
    private dockerLifecycle: DockerLifecycleService,
    private github: UserGithubService,
    private buildQueue: BuildConcurrencyService,
    private instantConfig: InstantAppConfigService,
    private domainVerification: DomainReconciliationQueueService,
    private dockerCommand: DockerCommandService,
    private hostnames: PlatformHostnamesService,
    private verification: DeploymentVerificationService,
    private promotion: DeploymentPromotionService,
    private monitor: DeploymentMonitorService,
    private resourceGuard: DeploymentResourceGuardService,
    private buildEnvPool: ProjectBuildEnvService,
  ) {}

  onModuleInit() {
    this.eventService.on(
      'deployments.deployment.created',
      this.handleDeploymentCreated.bind(this),
    );
    // A cancel or a forced finalize releases the project's active pointer
    // from outside this service: wake the queue through the same path a
    // finished build uses, so a resume never has to know that the lock
    // came from a person and not from a build.
    this.eventService.on(
      'deployments.deployment.queue-resume',
      this.handleQueueResume.bind(this),
    );
    // Fallback: re-process any deployments that were orphaned before a fix or
    // missed due to a handler error. Idempotent — runDeployment skips if not PENDING.
    this.recoverStuckDeployments().catch((err) =>
      this.logger.warn(
        `[worker] Stuck deployment recovery failed: ${err.message}`,
      ),
    );
    // The watchdog: a lane that should be moving but is not (a restart that
    // died mid-cutover, a slot that was never released) heals itself on the
    // next tick instead of waiting for the next deploy. Every five minutes.
    this.watchdog = setInterval(() => {
      this.watch().catch((err) => {
        this.watchFailureStreak += 1;
        this.logger.warn(
          `[watchdog] Queue watchdog tick failed (${this.watchFailureStreak} in a row): ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      });
    }, WATCH_INTERVAL_MS);
    if (typeof this.watchdog.unref === 'function') this.watchdog.unref();
    // The scheduler's own clock starts here: nothing has ticked yet, so the
    // next tick is one interval out, and the answer to "is it healthy" is
    // "it has not run since boot" until the first tick lands.
    this.nextWatchAt = new Date(Date.now() + WATCH_INTERVAL_MS);
  }

  onModuleDestroy() {
    if (this.watchdog) clearInterval(this.watchdog);
  }

  private async recoverStuckDeployments() {
    // A deployment that was mid-build when the API stopped is orphaned: the
    // build died with it. The API is the only builder, so anything still
    // marked BUILDING at startup is a leftover — it is put back to PENDING
    // and built again.
    const stuck = await this.prisma.deployment.findMany({
      where: { status: { in: ['PENDING', 'BUILDING', 'DEPLOYING'] } },
      select: { id: true, projectId: true, status: true },
    });
    if (!stuck.length) {
      // Even with no in-flight rows, a restart may have stranded a queue:
      // its waker only ever ran inside the process that just died.
      await this.wakeAllQueues().catch((err) =>
        this.logger.warn(
          `[worker] Queue wake after boot failed: ${err instanceof Error ? err.message : String(err)}`,
        ),
      );
      return;
    }
    this.logger.log(`[worker] Recovering ${stuck.length} stuck deployment(s)`);
    for (const d of stuck) {
      if (d.status === 'BUILDING') {
        await this.prisma.deployment.update({
          where: { id: d.id },
          data: { status: 'PENDING' },
        });
      }
    }
    await Promise.allSettled(
      stuck.map((d) =>
        d.status === 'DEPLOYING'
          ? this.recoverDeployingDeployment(d.id, d.projectId).catch(async (err) => {
              const msg = err instanceof Error ? err.message : String(err);
              this.logger.error(
                `[worker] Deployment ${d.id} cutover could not be recovered: ${msg}`,
              );
              await this.markFailed(d.id, d.projectId, msg);
            })
          : this.runDeployment(d.id, d.projectId, '').catch(async (err) => {
              // A recovery that fails must SAY so. Swallowed, the deployment sat
              // in BUILDING for ever with nothing running and nothing logged.
              const msg = err instanceof Error ? err.message : String(err);
              this.logger.error(
                `[worker] Deployment ${d.id} could not be recovered: ${msg}`,
              );
              await this.markFailed(d.id, d.projectId, msg);
            }),
      ),
    );
    // The waiting queue sits behind whatever was in flight; once the in-flight
    // rows are settled (or left for a running build), wake the queue for every
    // project that had one. Coalescing happens inside the waker.
    const projects = [...new Set(stuck.map((d) => d.projectId))];
    for (const projectId of projects) {
      await this.resumeQueue(projectId).catch((err) =>
        this.logger.warn(
          `[worker] Queue resume after recovery failed for ${projectId}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        ),
      );
    }
  }

  /**
   * The queue's watchdog: every five minutes, heal whatever a restart or a
   * dropped event left behind, without waiting for the next deploy.
   *
   * It is a boot-recovery on a timer. Same moves, same order, idempotent:
   *  - a BUILDING row whose build died with the process is re-driven;
   *  - a DEPLOYING row whose cutover was interrupted is probed and finished
   *    (or failed, naming the stuck container);
   *  - a project's waiting queue is woken — the wake is what unblocks the
   *    rest of the lane.
   */
  private async watch() {
    // The tick's own record, before the work: the dashboard's scheduler
    // line reads "the last tick ran, and the next is due", not a guess.
    this.lastWatchAt = new Date();
    this.nextWatchAt = new Date(Date.now() + WATCH_INTERVAL_MS);
    const stuck = await this.prisma.deployment.findMany({
      where: { status: { in: ['PENDING', 'BUILDING', 'DEPLOYING'] } },
      select: { id: true, projectId: true, status: true },
    });
    for (const d of stuck) {
      // This process is driving that row's build right now — it is not
      // stuck, it is working. The watchdog heals other processes' orphans,
      // not its own in-flight builds.
      if (this.inFlight.has(d.id)) continue;
      if (d.status === 'BUILDING') {
        // A BUILDING that has outlived its process is an orphan: the build
        // ran in that process's memory, and it is gone. Back to PENDING,
        // re-driven — the way a boot does it.
        await this.prisma.deployment.update({
          where: { id: d.id },
          data: { status: 'PENDING' },
        });
        await this.runDeployment(d.id, d.projectId, '').catch(async (err) => {
          const msg = err instanceof Error ? err.message : String(err);
          this.logger.error(
            `[worker] Watchdog: deployment ${d.id} could not be re-driven: ${msg}`,
          );
          await this.markFailed(d.id, d.projectId, msg).catch(() => {});
        });
      } else if (d.status === 'DEPLOYING') {
        // The one state no boot used to recover: the container is up, the
        // flip was never made. Probe and finish it — or fail it and say so.
        await this.recoverDeployingDeployment(d.id, d.projectId).catch(async (err) => {
          const msg = err instanceof Error ? err.message : String(err);
          this.logger.error(
            `[worker] Watchdog: deployment ${d.id} cutover could not be recovered: ${msg}`,
          );
          await this.markFailed(d.id, d.projectId, msg).catch(() => {});
        });
      }
    }
    // Whatever settled this tick (or did not settle at all, because the
    // waker's own event was dropped) unblocks what is behind it.
    await this.wakeAllQueues();
    // A clean tick resets the failure streak: health is "has it been
    // failing in a row", not "did it ever fail".
    this.watchFailureStreak = 0;
  }

  /**
   * Wake every project's queue, not just the ones with in-flight rows: a
   * queue stranded by a restart has no active pointer to find it by, and it
   * is the only one that would never be woken again.
   */
  private async wakeAllQueues() {
    const projects = await this.prisma.deployment.findMany({
      where: { status: { in: ['QUEUED', 'PENDING'] } },
      select: { projectId: true },
      distinct: ['projectId'],
    });
    for (const p of projects) {
      await this.resumeQueue(p.projectId).catch((err) =>
        this.logger.warn(
          `[worker] Queue wake failed for ${p.projectId}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        ),
      );
    }
  }

  /**
   * Probe a cutover: is the new container up, and — for services that must
   * answer HTTP — is it answering? The same two questions the live build
   * asks and the recovery asks; one place answers them, so the probe cannot
   * drift between the three.
   */
  async probeCutover(
    deploymentId: string,
    projectId: string,
  ): Promise<{
    containerName: string;
    running: boolean;
    healthy: boolean;
    deploymentUrl: string;
    timeoutSeconds: number;
  } | null> {
    const deployment = await this.prisma.deployment.findUnique({
      where: { id: deploymentId },
      include: { project: true, release: true },
    });
    if (!deployment || !deployment.project) return null;
    const project = deployment.project;
    if (project.deletedAt || !deployment.release?.imageTag) return null;

    const profile = getProfile(project.type || 'DOCKER');
    const buildConfig = await this.prisma.buildConfig.findUnique({
      where: { projectId },
    });
    const timeoutSeconds = buildConfig?.startupTimeoutSeconds ?? 120;
    const port = deployment.release.runtimePort ?? profile.defaultPort;
    const containerName = deploymentContainerName(project.slug, deploymentId);

    const running = this.dockerCommand.containerRunning(containerName);
    const healthy = profile.requiresHealthCheck
      ? await this.dockerCommand.waitForHealth(
          containerName,
          profile.healthCheckPath,
          port,
          timeoutSeconds * 1000,
        )
      : running;

    const deploymentUrl = profile.requiresRoute
      ? `https://${this.hostnames.defaultHost(project.slug)}`
      : '';

    return { containerName, running, healthy, deploymentUrl, timeoutSeconds };
  }

  /**
   * A DEPLOYING row whose build process died (an API restart mid-cutover)
   * is the one state nothing else recovers: the container is up, the
   * previous one still serves, the pointer is set, and the success path —
   * the flip, the lock release — will never run on its own.
   *
   * The recovery finishes that step, or records the failure so a person can
   * see it and act: the container is probed the way the build probed it
   * (health path, then root, against the recorded port). Healthy — the
   * cutover is completed from here: same flip, same cleanup, same queue
   * wake. Unhealthy — the deployment is marked failed with the reason,
   * and the previous version keeps serving exactly where it was.
   */
  private async recoverDeployingDeployment(
    deploymentId: string,
    projectId: string,
  ) {
    const held = await this.prisma.deployment.findUnique({
      where: { id: deploymentId },
      select: { stage: true },
    });
    if (held?.stage === 'awaiting-promotion') {
      // A verified candidate its owner chose to promote BY HAND: this is
      // not a stuck cutover. Production is serving exactly where it was,
      // the candidate is verified and holding, and the next event is a
      // person's Promote (or a cancel that tears the candidate down). The
      // watchdog and the boot both leave it where it is — finishing it on
      // the owner's behalf is exactly what the hold exists to prevent.
      this.logger.log(
        `[worker] ${deploymentId} is holding at awaiting-promotion — left for the owner's promote verb`,
      );
      return;
    }

    const probe = await this.probeCutover(deploymentId, projectId);
    if (!probe) {
      throw new Error(
        'The cutover cannot be finished: no build record (image) for this deployment',
      );
    }

    this.logger.log(
      `[worker] ${deploymentId} was left in DEPLOYING — probing ${probe.containerName} to finish the cutover`,
    );

    if (probe.healthy) {
      await this.completeCutover(
        deploymentId,
        projectId,
        '',
        probe.deploymentUrl,
      );
    } else {
      throw new Error(
        `The cutover was interrupted and the new container ${probe.containerName} is not answering — ` +
          `the previous version keeps serving. Check its logs, or use the cancel verb to clear the queue.`,
      );
    }
  }

  /**
   * The cutover, one implementation: the live success path, the recovery
   * and a person's forced finalize all end here, so a restart can finish
   * what a live build started — the flip, the lock release, the queue
   * wake — instead of leaving the project on a container nothing in the
   * database names.
   */
  async completeCutover(
    deploymentId: string,
    projectId: string,
    userId: string,
    deploymentUrl: string,
  ) {
    const deployment = await this.prisma.deployment.findUnique({
      where: { id: deploymentId },
      include: { release: true, project: true },
    });
    if (!deployment) return;

    // The flip itself is the promotion: from this write on the row is the
    // production version, and everything after it is cleanup. The marker
    // lands BEFORE the success write so a crash in the middle of the
    // cutover reads "promoting", not "complete".
    await recordStage(this.prisma, deploymentId, 'promoting');

    await this.prisma.deployment.update({
      where: { id: deploymentId },
      data: {
        status: 'SUCCESS',
        deploymentUrl,
        completedAt: new Date(),
        // The row may still carry the queue's "waiting for X to finish"
        // line from when it was queued. Success is not a failure, and a
        // SUCCESS row that keeps showing a waiting message is the bug the
        // dashboard kept reporting — clear the reason at the settle.
        failureReason: null,
        // A cancel request that raced the cutover is settled by it: the
        // row is SUCCESS, and a settled row carries no request.
        cancelRequestedAt: null,
      },
    });
    await recordStage(this.prisma, deploymentId, 'complete');
    await this.prisma.project.update({
      where: { id: projectId },
      data: { lastDeployAt: new Date() },
    });
    await this.emit(
      deploymentId,
      projectId,
      userId,
      'deployments.deployment.succeeded',
      { deploymentUrl },
    );

    // A build that finishes BEHIND a newer success must not move
    // production backwards: the version is recorded as SUCCESS (it
    // did succeed), but the names, the active pointer and the
    // deployed-commit reference stay on the newer one.
    const superseded = !!(await this.prisma.deployment.findFirst({
      where: {
        projectId,
        id: { not: deploymentId },
        status: 'SUCCESS',
        createdAt: { gt: deployment.createdAt },
      },
      select: { id: true },
    }));

    if (superseded) {
      this.logger.log(
        `[runner] ${deploymentId} succeeded behind a newer success — production stays where it is`,
      );
    } else {
      // The project has ONE production target: the names that pointed
      // at the previous deployment follow the new one — that is what
      // "the deployment replaced the live one" means to a person's
      // domain.
      await this.prisma.domain.updateMany({
        where: { projectId, deploymentId: { not: deploymentId } },
        data: { deploymentId },
      });

      // Publish the deployment's custom domains to Traefik — and ONLY
      // after the names followed the new deployment: a sync before the
      // re-link writes the previous deployment's router, and that
      // container is torn down a moment later, so the domain serves a
      // 502 until the next sync, which never comes on its own. The
      // default hostname is published by Traefik's Docker provider
      // from the container labels; this covers the rest.
      await this.routes.sync();

      // P3: the Cloudflare tunnel is the second routing plane. This cutover
      // changed the active deployment's container IP, so re-publish the
      // deployment's tunnel hosts now — before the predecessor is drained —
      // or the ingress keeps pointing at a dead IP (502).
      this.eventService.emit('deployment.tunnel_publish', null, { deploymentId, source: 'cutover' });

      // The commit production now runs — the push gate's dedup key.
      if (deployment.release?.commitSha) {
        await this.prisma.project.update({
          where: { id: projectId },
          data: { lastDeployedCommit: deployment.release.commitSha },
        });
      }

      // And ask for their verification now: the routes exist, the
      // container is healthy — the certificate pre-warm and the HTTPS
      // check should run this minute, not on the next schedule tick.
      const attachedDomains = await this.prisma.domain.findMany({
        where: { projectId, deploymentId },
        select: { id: true },
      });
      for (const domain of attachedDomains) {
        try {
          await this.domainVerification.enqueue(domain.id, 'recovery');
        } catch {
          /* the queue is best-effort — the schedule still runs */
        }
      }

      // Clean up the previous version — and the way it is cleaned depends
      // on the project's own doctrine. Blue-green DRAINS it: in-flight
      // connections finish their window, the container is stopped and kept
      // for the rollback window, and nothing is removed. Recreate tears it
      // down, as the hard cut demands. Both only when THIS deployment owns
      // production: a superseded success must not touch the newer
      // container that replaced it.
      const cutoverProfile = getProfile(deployment.project?.type || 'DOCKER');
      const cutoverStrategy =
        (await this.prisma.buildConfig.findUnique({ where: { projectId } }))
          ?.strategy ?? 'recreate';
      if (cutoverStrategy === 'blue_green' && cutoverProfile.requiresRoute) {
        await this.promotion.drainPredecessor(
          projectId,
          deploymentId,
          deployment.project?.slug ?? '',
        );
        // The flip is done, but a blue-green promotion is not finished
        // until the version survives its watch window: the monitor reads
        // the live host's availability, 5xx share and container state, and
        // rolls back on its own when the project keeps that option open.
        // When autoRollback is off the watch still runs — it records the
        // "verified after N seconds" verdict, just without the action.
        this.monitor.arm(deploymentId);
      } else {
        await this.cleanupPreviousDeployment(
          projectId,
          deploymentId,
          deployment.project?.slug ?? '',
        );
      }
    }

    // The lane is released BEFORE the queue is woken: a waker that sees the
    // pointer still set will defer to the thing it thinks is moving, and
    // the queue will wait for an event that will never come.
    await this.releaseActivePointer(projectId, deploymentId);
    await this.wakeQueue(projectId);
  }

  /** The queue's one waker from outside: cancel, finalize, recovery, watchdog. */
  private handleQueueResume(event: any) {
    const projectId = event?.metadata?.projectId ?? event?.projectId;
    if (!projectId) return;
    void this.resumeQueue(projectId).catch((err) =>
      this.logger.warn(
        `[worker] Queue resume failed: ${err instanceof Error ? err.message : String(err)}`,
      ),
    );
  }

  /** Fire-and-forget wake with a warning on failure — the settle path. */
  private async wakeQueue(projectId: string): Promise<void> {
    try {
      await this.resumeQueue(projectId);
    } catch (err) {
      this.logger.warn(
        `[worker] Queue wake after settle failed for ${projectId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  /**
   * The queue's one waker: it is called after every settle — a build
   * finishing (success or failure), a cancel, a forced finalize, a
   * recovery, the watchdog.
   *
   * Waiting rows are QUEUED: the queue's own state, backfilled over the
   * legacy BLOCKED rows by the migration. Nothing else writes it, and
   * nothing else moves it — a resume runs only when the in-flight thing
   * it waits for has settled.
   *
   * Coalesce to the newest. The lane is one: whatever commit is furthest
   * ahead is what production is going to run next, and building an older
   * commit that the newer one covers would only finish into SUPERSEDED.
   * So: the newest waiting row runs now; every older waiting row whose
   * commit the newest covers is recorded SUPERSEDED with the reason, not
   * failed and not built.
   *
   * Two rows that name the SAME commit are not two builds: the queue has
   * already delivered that commit (or is about to), and a second build of
   * it is waste. The duplicate is recorded — superseded, with the reason
   * in its row — not built.
   */
  async resumeQueue(projectId: string): Promise<void> {
    const activePointer = await this.prisma.projectSettings.findUnique({
      where: { projectId },
    });
    if (activePointer?.activeDeploymentId) {
      const active = await this.prisma.deployment.findUnique({
        where: { id: activePointer.activeDeploymentId },
        select: { id: true, status: true },
      });
      if (active) {
        // A row THIS process is driving right now — its status may have
        // regressed (a lost write), but the build is running and will
        // settle and wake the queue on its own.
        if (this.inFlight.has(active.id)) return;
        if (active.status === 'BUILDING' || active.status === 'DEPLOYING') {
          // Live work holds a FRESH lease: the driver renews it every 60 s
          // while it works, so a lease that still has time left means the
          // build is alive somewhere and will settle the queue itself.
          const lease = activePointer.laneLeaseUntil;
          const leaseFresh =
            lease instanceof Date && lease.getTime() > Date.now();
          if (leaseFresh) return;
          // STALE lease: the driver died. Re-drive the orphan now, instead
          // of letting the five-minute watchdog be the only thing that
          // notices. Nothing here is blindly failed — a BUILDING row
          // restarts from scratch (its 15-minute build already cannot be
          // resumed, only re-run) and a DEPLOYING row is probed: a healthy
          // candidate finishes the cutover, a dead one is marked failed.
          this.logger.log(
            `[worker] ${active.id} holds the lane with a stale lease (driver ${activePointer.laneDriver ?? 'unknown'} died) — re-driving it`,
          );
          await this.emit(
            active.id,
            projectId,
            '',
            'deployments.deployment.recovered',
            {
              previousStatus: active.status,
              driver: activePointer.laneDriver ?? 'unknown',
              by: 'queue-waker',
            },
          );
          if (active.status === 'BUILDING') {
            // Back to PENDING and drive it fresh — the build itself is the
            // restart; no container existed to preserve.
            await this.prisma.deployment.update({
              where: { id: active.id },
              data: { status: 'PENDING' },
            });
            void this.runDeployment(active.id, projectId, '');
            return;
          }
          // DEPLOYING: probe the candidate and finish or fail the cutover.
          try {
            await this.recoverDeployingDeployment(active.id, projectId);
          } catch (err) {
            await this.markFailed(
              active.id,
              projectId,
              `Recovery of the stuck cutover failed: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
          return;
        }
        // A QUEUED (or PENDING) occupant that nothing in this process is
        // driving is an orphan: the process that grabbed the lane died
        // before it ever built. Deferring on it is the 2026-12-14
        // soostori deadlock — every later deployment in the project sat
        // "waiting for deployment … to finish" behind a row no process
        // would ever run. Fall through: the occupant is in the waiting
        // list the waker is about to coalesce, so the coalesce either
        // drives it or supersedes it.
      }
    }

    const waiting = await this.prisma.deployment.findMany({
      where: { projectId, status: 'QUEUED' },
      // The lane is one, and it goes to the newest commit — the coalesce.
      orderBy: { createdAt: 'desc' },
      include: { release: true },
    });
    if (!waiting.length) return;

    const newest = waiting[0];

    // The newest row this process is already driving: the waker's own hand
    // is on the wheel. The waker does not take the wheel from it — it
    // waits for the settle that will wake the queue again.
    if (this.inFlight.has(newest.id)) return;

    // The older waiting rows: each one is superseded by the commit that
    // will actually ship. The newest runs; it is not superseded by
    // itself.
    for (const row of waiting.slice(1)) {
      const commitSha = row.release?.commitSha;
      const newestSha = newest.release?.commitSha;
      if (
        commitSha &&
        newestSha &&
        commitSha !== newestSha &&
        (await this.commitIsInProduction(projectId, row.id, commitSha))
      ) {
        // The commit the newest will ship is already live — the newest
        // itself is a duplicate, and so is this one.
        await this.supersede(
          row.id,
          projectId,
          `Commit ${commitSha.slice(0, 12)} is already in production (deployment ${await this.findLiveDeployment(projectId, commitSha)}) — this duplicate build was skipped.`,
          null,
        );
        continue;
      }
      // A row the branch-head read could not name a commit for (the source
      // was unreachable, the platform has no GitHub connection) records an
      // EMPTY commit — the coalesce still holds: the newest of the waiting
      // rows runs, the rest say so. The reason must not name a commit that
      // was never there.
      const newestCommitLabel = newestSha
        ? `commit ${newestSha.slice(0, 12)}`
        : 'the newest queued deployment';
      await this.supersede(
        row.id,
        projectId,
        `Superseded by ${newestCommitLabel} — a newer commit arrived before this deployment started`,
        newest.id,
      );
    }

    // The newest runs, or is deduped against production.
    const newestSha = newest.release?.commitSha;
    if (newestSha && (await this.commitIsInProduction(projectId, newest.id, newestSha))) {
      const live = await this.findLiveDeployment(projectId, newestSha);
      await this.supersede(
        newest.id,
        projectId,
        `Commit ${newestSha.slice(0, 12)} is already in production (deployment ${live}) — this duplicate build was skipped.`,
        live ?? null,
      );
      await this.wakeQueue(projectId);
      return;
    }

    await this.runDeployment(newest.id, projectId, '').catch(async (err) => {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(
        `[worker] Queued deployment ${newest.id} could not be resumed: ${msg}`,
      );
      await this.markFailed(newest.id, projectId, msg).catch(() => {});
    });
    // runDeployment settled (success, failure, or it re-queued behind a
    // lane it now sees busy). Each settle wakes the queue itself.
  }

  private async commitIsInProduction(
    projectId: string,
    excludeId: string,
    commitSha: string,
  ): Promise<boolean> {
    const live = await this.prisma.deployment.findFirst({
      where: {
        projectId,
        status: 'SUCCESS',
        id: { not: excludeId },
        release: { commitSha },
      },
      select: { id: true },
    });
    return !!live;
  }

  private async findLiveDeployment(
    projectId: string,
    commitSha: string,
  ): Promise<string | null> {
    const live = await this.prisma.deployment.findFirst({
      where: {
        projectId,
        status: 'SUCCESS',
        release: { commitSha },
      },
      select: { id: true },
      orderBy: { completedAt: 'desc' },
    });
    return live?.id ?? null;
  }

  /**
   * A deployment that settles WITHOUT owning production hands its hostnames
   * back to the version that is actually running.
   *
   * An attached domain is pointed at the new deployment at CREATION time,
   * so the cutover can move the names atomically on success. Every terminal
   * state that is not SUCCESS (a failed build, a cancelled cutover, a
   * superseded queue row) leaves that pointer behind — and the routes
   * renderer publishes a custom domain's router only for the domains linked
   * to the newest SUCCESS. If the owner does not give the names back, the
   * domain is left unrouted and only the running version's internal host
   * survives. The first version of this property orphaned soostori.co.ke
   * on 2026-12-14 when a build failed with the domain still pointing at
   * the dead deployment.
   *
   * Best effort by design: a failure report must never fail over the
   * routing repair it triggers.
   */
  async releaseDomainOwnership(
    deploymentId: string,
    projectId: string,
  ): Promise<void> {
    try {
      const owned = await this.prisma.domain.findFirst({
        where: { projectId, deploymentId },
        select: { id: true },
      });
      if (!owned) return;

      const survivor = await this.prisma.deployment.findFirst({
        where: { projectId, status: 'SUCCESS', id: { not: deploymentId } },
        orderBy: { createdAt: 'desc' },
        select: { id: true },
      });
      await this.prisma.domain.updateMany({
        where: { projectId, deploymentId },
        data: { deploymentId: survivor?.id ?? null },
      });
      this.logger.log(
        `[runner] ${deploymentId.slice(0, 8)} settled without owning production — its hostnames follow ${
          survivor ? survivor.id.slice(0, 8) : 'no surviving version (unlinked)'
        }`,
      );
      await this.routes.sync();
      this.eventService.emit('deployment.tunnel_publish', null, { deploymentId, source: 'hostname-release' });
    } catch (err) {
      this.logger.warn(
        `[runner] Releasing the hostnames of ${deploymentId.slice(0, 8)} failed: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  /**
   * A waiting row that will never build: the queue moved past it. Recorded,
   * with the reason, so a person reading the list knows exactly why the row
   * says SUPERSEDED instead of FAILED.
   */
  private async supersede(
    deploymentId: string,
    projectId: string,
    reason: string,
    supersededBy: string | null,
  ): Promise<void> {
    this.logger.log(`[worker] ${deploymentId} superseded — ${reason}`);
    await this.prisma.deployment.update({
      where: { id: deploymentId },
      data: {
        status: 'SUPERSEDED',
        completedAt: new Date(),
        supersededById: supersededBy,
      },
    });
    await recordStage(this.prisma, deploymentId, 'superseded', reason);
    // It will never own production — its attached hostnames go back to the
    // surviving version now, not at some later tick.
    await this.releaseDomainOwnership(deploymentId, projectId);
    await this.emit(deploymentId, projectId, '', 'deployments.deployment.superseded', {
      reason,
      supersededBy,
    });
  }

  private async handleDeploymentCreated(event: any) {
    // The payload IS the event's metadata — `emit(type, projectId, payload)`
    // puts it there. The project the deployment belongs to is on the event
    // itself, not in the payload, and reading it from the payload meant the
    // worker never had both halves: every deployment sat in PENDING for
    // ever, and nothing was ever built.
    const payload = event?.metadata ?? {};
    const deploymentId = payload.deploymentId;
    const projectId = payload.projectId ?? event?.projectId;
    const userId = payload.userId ?? event?.actorId ?? '';
    const envVars = payload.envVars as Record<string, string> | undefined;
    if (!deploymentId || !projectId) {
      this.logger.warn('[worker] Missing deploymentId/projectId');
      return;
    }
    this.logger.log(`[worker] Processing deployment ${deploymentId}`);
    try {
      await this.runDeployment(
        deploymentId,
        projectId,
        (userId as string) || '',
        envVars,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(`[worker] Deployment ${deploymentId} threw: ${msg}`);
      await this.markFailed(deploymentId, projectId, msg);
    }
  }

  async runDeployment(
    deploymentId: string,
    projectId: string,
    userId: string,
    deployEnvVars?: Record<string, string>,
  ) {
    const deployment = await this.prisma.deployment.findUnique({
      where: { id: deploymentId },
      include: { project: true, release: true },
    });
    if (!deployment) {
      this.logger.error(`[worker] Deployment ${deploymentId} not found`);
      return;
    }
    // PENDING: just created. QUEUED: a waiting row the waker coalesced —
    // it already holds the lane by the time the waker hands it here, and
    // it must run from the state it is in rather than be put back.
    if (!['PENDING', 'QUEUED'].includes(deployment.status)) {
      this.logger.warn(
        `[worker] Deployment ${deploymentId} is ${deployment.status}, skipping`,
      );
      return;
    }

    // A deleted project's build must not finish: its containers were torn
    // down at the delete, and a success that lands after the delete would
    // redeploy a project that no longer exists — and re-own the name.
    // (The teardown already stopped what was in flight; this is the second
    // line for anything that reached PENDING in between.)
    if (deployment.project?.deletedAt) {
      this.logger.log(
        `[worker] Deployment ${deploymentId} belongs to a deleted project — not running it`,
      );
      await this.markFailed(
        deploymentId,
        projectId,
        'The project was deleted before this build could run',
      );
      return;
    }

    const settings = await this.prisma.projectSettings.findUnique({
      where: { projectId },
    });
    if (settings?.activeDeploymentId) {
      const active = await this.prisma.deployment.findUnique({
        where: { id: settings.activeDeploymentId },
        select: { id: true, status: true, releaseId: true },
      });
      if (
        active &&
        active.id !== deploymentId &&
        ['QUEUED', 'BUILDING', 'DEPLOYING'].includes(active.status)
      ) {
        // Another deployment owns the lane. This one is not rejected and
        // not "blocked" — it WAITS: the same commit may already be queued
        // (a redelivered webhook), and a newer commit supersedes every
        // older one that has not started yet.
        //
        // The exclusion is the re-drive: when the lane's occupant is this
        // very row, it is the stranded holder from a crash (it took the
        // lane, the process died before it built, and nothing in this
        // process drives it). It does not wait on itself — it re-takes
        // the claim below and builds. Double-driving the same row is
        // prevented upstream: every waker (the queue-resume event, the
        // watchdog tick, boot recovery) checks `inFlight` before driving.
        await this.enqueueWaiting(deploymentId, projectId, userId, active);
        return;
      }
    }

    // The claim and the lease, one write: from this moment the lane is
    // ours until the deadline, and the deadline is what every other
    // waker and the watchdog will test to decide "alive, leave it" from
    // "crashed, take it back".
    await this.prisma.projectSettings.upsert({
      where: { projectId },
      create: {
        projectId,
        activeDeploymentId: deploymentId,
        laneLeaseUntil: new Date(Date.now() + LANE_LEASE_MS),
        laneDriver: 'worker',
      },
      update: {
        activeDeploymentId: deploymentId,
        laneLeaseUntil: new Date(Date.now() + LANE_LEASE_MS),
        laneDriver: 'worker',
      },
    });

    await this.prisma.deployment.update({
      where: { id: deploymentId },
      data: { status: 'QUEUED' },
    });
    await this.emit(
      deploymentId,
      projectId,
      userId,
      'deployments.deployment.queued',
      {},
    );

    // Wait for a build slot. A build is heavy, and the box is often a small
    // one — two at once fight each other and can push the machine into swap,
    // which slows the API down with them. A deployment beyond the cap waits
    // in QUEUED, which is what that state is for.
    const releaseSlot = await this.buildQueue.acquire();

    // The build log, and the way it is persisted: lines are appended in
    // memory, fanned out as events, and written through to the release every
    // few seconds — so the console can poll the log and see the build while
    // it happens. Declared here, above the try, so the catch can flush what
    // the build said before the failure is recorded.
    const logs: string[] = [];
    let flushTimer: ReturnType<typeof setTimeout> | null = null;
    let lastFlushedLength = 0;
    const flushLogs = async () => {
      const currentLength = logs.length;
      if (currentLength === lastFlushedLength || !deployment.releaseId) return;
      lastFlushedLength = currentLength;
      try {
        await this.prisma.release.update({
          where: { id: deployment.releaseId },
          data: { buildLogs: logs.join('\n') },
        });
      } catch {
        /* non-fatal — will retry on next flush */
      }
    };
    const onLog = (line: string) => {
      // A credential that reaches a log is a credential that has leaked —
      // build tools echo their arguments, and clone errors quote the URL.
      const safe = scrubSecrets(line);
      logs.push(safe);
      // Realtime: fan out each build log line to project:<id> so the deployment
      // LogViewer can subscribe via socket instead of polling GET /deployments/:id/logs.
      // Fire-and-forget — emit() returns void; failures must not block the build.
      void this.emit(
        deploymentId,
        projectId,
        userId,
        'deployments.deployment.log',
        { line: safe, index: logs.length - 1 },
      );
      // Debounce: schedule a flush 3s from now, or reset if one is pending
      if (flushTimer) clearTimeout(flushTimer);
      flushTimer = setTimeout(() => {
        flushLogs().catch(() => {});
      }, 3000);
    };

    // The build starts: this is the row's first real work, and the timeline
    // records it from here — queue wait is measured to this moment, and a
    // crash in the middle of the build still leaves the stage behind it.
    await recordStage(this.prisma, deploymentId, 'building');

    // This process now owns the build: the waker and the watchdog both
    // read the database, and this is the only place that says "no, the
    // build is alive, in me". It is dropped in the finally, so a build
    // that throws, fails, or is cancelled releases the claim.
    this.inFlight.add(deploymentId);
    // The in-memory claim says "alive right now"; the database lease says
    // "alive right now AND here is the proof a restarted process can
    // check". While the loop runs, the proof is renewed — a build that
    // survives five minutes without a renewal is the crash the waker
    // exists to find, and the waker will take this lane back.
    const renewLease = async () => {
      try {
        await this.prisma.projectSettings.update({
          where: { projectId },
          data: { laneLeaseUntil: new Date(Date.now() + LANE_LEASE_MS) },
        });
      } catch (err) {
        // A renewal that misses once is fine — the next one covers the
        // gap, and a lease write that fails repeatedly is a database
        // problem the failure below will surface.
        this.logger.warn(
          `[lease] ${deploymentId} renewal failed: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    };
    const leaseRenewal = setInterval(renewLease, LANE_LEASE_RENEW_MS);
    leaseRenewal.unref();
    try {
      await this.prisma.deployment.update({
        where: { id: deploymentId },
        data: { status: 'BUILDING' },
      });
      await this.emit(
        deploymentId,
        projectId,
        userId,
        'deployments.deployment.building',
        {},
      );

      const projectEnv = await this.prisma.projectEnv.findMany({
        where: { projectId },
      });
      // The scopes, in precedence order: the project's own variables, then
      // the data-plane link, then the deployment's own. The environment
      // gate reads them side by side — a variable set at two scopes with
      // differing values is a conflict, and the highest-precedence scope
      // wins. Each scope keeps its own list, so the gate sees the overlap.
      const projectVars = this.decryptEnvVars(projectEnv);
      const instantVars: { key: string; value: string }[] = [];
      const deployVars: { key: string; value: string }[] = [];

      // Link the deployment to the project's data plane. An application's
      // tables, users and permissions live in its Instant app, so it needs
      // the app id and the hosts to reach it — under the names Instant's own
      // SDK reads, so it connects with no configuration of its own.
      //
      // A variable the operator has set themselves is left alone: they set
      // it deliberately.
      const instantEnv = await this.instantConfig.environmentFor(projectId);
      if (instantEnv) {
        const set = new Set(projectVars.map((e) => e.key));
        const linked = Object.entries(instantEnv).filter(
          ([key]) => !set.has(key),
        );
        for (const [key, value] of linked) instantVars.push({ key, value });
        if (linked.length) {
          this.logger.log(
            `[worker] Linked ${linked.length} Instant variable(s) into the deployment: ` +
              linked.map(([k]) => k).join(', '),
          );
        }
      }
      // Merge deploy-time env vars (from the wizard) on top of project env vars.
      // Deploy-time values take precedence so users can override without editing project settings.
      if (deployEnvVars && Object.keys(deployEnvVars).length > 0) {
        for (const [key, value] of Object.entries(deployEnvVars)) {
          deployVars.push({ key, value });
        }
        this.logger.log(
          `[worker] Merged ${deployVars.length} deploy-time env var(s) onto ${projectVars.length} project env var(s)`,
        );
      }
      // What the container runs on: the merge, highest scope last.
      const merged = new Map<string, string>();
      for (const entry of projectVars) merged.set(entry.key, entry.value);
      for (const entry of instantVars) merged.set(entry.key, entry.value);
      for (const entry of deployVars) merged.set(entry.key, entry.value);
      const runtimeEnv = Array.from(merged, ([key, value]) => ({ key, value }));
      // The build-time pool (C1): what the BUILD step can see, so a
      // bundler inlines it into the artifact. Kept out of `runtimeEnv`
      // on purpose — it is not a container runtime variable, and mixing
      // the pools is how a "build-only" VITE_ key would leak into the
      // container's env. On a name clash inside the build stage the
      // build pool wins (it is the explicit "inline this" statement).
      const buildEnvVars = await this.buildEnvPool.decryptedPool(projectId);
      if (buildEnvVars.length > 0) {
        this.logger.log(
          `[worker] Build-time pool: ${buildEnvVars.length} var(s) will be inlined by the build stage: ` +
            buildEnvVars.map((e) => e.key).join(', '),
        );
      }
      // Names only, never values: what this build received, for the
      // `deployments get` observability a customer confirmed they needed
      // (C6 — stop reverse-engineering the shipped bundle).
      await this.prisma.deployment.update({
        where: { id: deploymentId },
        data: {
          buildEnvKeys: buildEnvVars.map((e) => e.key),
          runtimeEnvKeys: [
            ...new Set(
              [...projectVars, ...instantVars, ...deployVars].map((e) => e.key),
            ),
          ],
        },
      });
      // What the gate validates: every scope, so an overlap is visible.
      const availableVars = [
        ...projectVars.map((e) => ({ ...e, source: 'project' as const })),
        ...instantVars.map((e) => ({ ...e, source: 'environment' as const })),
        ...deployVars.map((e) => ({ ...e, source: 'deployment' as const })),
      ];
      const buildConfig = await this.prisma.buildConfig.findUnique({
        where: { projectId },
      });

      // Resolve the project owner's connected GitHub token so private repos clone
      // without prompting (parseSource reconstructs the URL from release.sourceUrl
      // but carries no credentials). Anonymous clone still works for public repos.
      const githubCreds = deployment.project?.ownerId
        ? await this.github.getCloneCredentials(deployment.project.ownerId)
        : null;
      const source = this.parseSource(deployment, githubCreds ?? undefined);

      const projectType = deployment.project.type || 'DOCKER';
      const buildProvider = this.buildProviderFactory.getProvider(
        projectType,
        source,
        deployment.project.slug,
      );

      // The project's replacement doctrine, read at deployment time — a
      // switch mid-flight changes the NEXT deployment, not this one.
      // Blue-green is a traffic doctrine: without a route there is nothing
      // to switch, so an unrouted type always takes the recreate path.
      const profile = getProfile(projectType);
      const blueGreen =
        (buildConfig?.strategy ?? 'recreate') === 'blue_green' &&
        profile.requiresRoute;
      // The candidate's gate, when it has one: the expand phase and the
      // crash-loop call run before its readiness is judged, the smoke test
      // runs once it is healthy. The recreate path carries no hooks at
      // all — the gate does not exist where there is no candidate.
      const gates = blueGreen
        ? this.verification.candidateGates({
            deploymentId,
            buildConfig: {
              migrateCommand: buildConfig?.migrateCommand,
              verifyCommand: buildConfig?.verifyCommand,
            },
          })
        : null;

      // The host's own veto, under ANY strategy: the heavy moment is the
      // build, and a build runs before every cutover — blue-green or
      // recreate. A Next.js build peaks far above the container's runtime
      // ceiling, and a host already leaning on swap is exactly where that
      // peak OOMs the exporter and leaves a domain orphaned (the 05:54
      // soostori build of 2026-12-14 died at `exporting to image` with the
      // box swap-full). The guard reads the host's real headroom — free
      // memory AND free swap, against the build's need; when it would push
      // the host past its envelope, the project's own policy decides what
      // a "no" means. 'fail' records the deployment and names the pressure;
      // 'wait' holds it in the queue with the reason on the timeline and
      // releases the lane, so the queue's own five-minute tick re-drives it
      // when the host recovers — a hold, not a rejection, and not a tight
      // loop (no wake is emitted here: the tick IS the retry).
      const guard = await this.resourceGuard.evaluate({
        memoryLimitMb: buildConfig?.memoryLimitMb,
      });
      if (!guard.ok) {
        if ((buildConfig?.resourceGuard ?? 'wait') === 'fail') {
          await this.markFailed(
            deploymentId,
            projectId,
            `Host resource pressure: ${guard.reason} — the build was not started`,
          );
          return;
        }
        await recordStage(
          this.prisma,
          deploymentId,
          'waiting',
          `Host resource pressure: ${guard.reason} — held, the queue's own tick retries`,
        );
        await this.prisma.deployment.update({
          where: { id: deploymentId },
          data: { status: 'QUEUED' },
        });
        await this.releaseActivePointer(projectId, deploymentId);
        return;
      }

      // The gate passed, the slot is held: the build is about to touch
      // the machine. The marker tells the queue strip "something real is
      // happening", distinct from the lane hold above it.
      await recordStage(this.prisma, deploymentId, 'preparing');

      const { buildResult, deployResult, envValidation } =
        await this.buildRunner.buildAndDeploy(buildProvider, {
          deploymentId,
          releaseId: deployment.releaseId!,
          projectId,
          projectSlug: deployment.project.slug,
          projectType,
          source,
          envVars: runtimeEnv,
          buildEnvVars,
          // The gate's snapshot, built from this same merge: the variables
          // in every scope they are set at, the commit, and the BuildConfig
          // revision — so the check validates exactly what the build will
          // run on, and an overlap between scopes is visible to it.
          availableVars,
          envGate: (buildConfig?.envGate ?? 'fail') as EnvGateMode,
          envRequirements: Array.isArray(buildConfig?.envRequirements)
            ? (buildConfig!.envRequirements as unknown as EnvRequirement[])
            : undefined,
          requiredEnvVars: buildConfig?.requiredEnvVars,
          commitSha: deployment.release?.commitSha || undefined,
          configRevision: buildConfig
            ? `${buildConfig.id}:${buildConfig.updatedAt.toISOString()}`
            : undefined,
          buildTarget: buildConfig?.buildTarget || undefined,
          buildOverrides: {
            installCommand: buildConfig?.installCommand || undefined,
            buildCommand: buildConfig?.buildCommand || undefined,
            startCommand: buildConfig?.startCommand || undefined,
            port: buildConfig?.port || undefined,
            // The project's own ceilings; absent, the platform's own apply.
            memoryLimitMb: buildConfig?.memoryLimitMb ?? undefined,
            cpuLimitMillicpu: buildConfig?.cpuLimitMillicpu ?? undefined,
          },
          startupTimeoutSeconds: buildConfig?.startupTimeoutSeconds ?? 120,
          onLog,
          // In-build cancel: the operator's flag on the row, read at each
          // stage boundary. The build stops AT the boundary it meets next
          // — after the fetch, or after the image export — and the
          // sentinel the runner returns settles the row as a cancellation
          // below, not a failure.
          cancelCheck: async () => {
            const row = await this.prisma.deployment.findUnique({
              where: { id: deploymentId },
              select: { cancelRequestedAt: true },
            });
            return row?.cancelRequestedAt ? 'cancelled' : null;
          },
          // Blue-green: the candidate starts UNROUTED and gated; the
          // recreate path passes none of these and is what ran before.
          ...(gates
            ? {
                exposeRoute: false,
                containerRole: 'candidate' as const,
                beforeHealth: gates.beforeHealth,
                afterHealth: gates.afterHealth,
              }
            : {}),
          onDeploy: async () => {
            // The image is built; the container is about to start. This state
            // existed in the enum but was never written.
            await this.prisma.deployment.update({
              where: { id: deploymentId },
              data: { status: 'DEPLOYING' },
            });
            await recordStage(this.prisma, deploymentId, 'deploying');
            await this.emit(
              deploymentId,
              projectId,
              userId,
              'deployments.deployment.deploying',
              {},
            );
          },
        });

      // Final flush of all logs (cancel any pending debounce timer)
      if (flushTimer) clearTimeout(flushTimer);

      if (deployment.releaseId) {
        await this.prisma.release.update({
          where: { id: deployment.releaseId },
          data: {
            buildLogs: logs.join('\n'),
            buildDurationMs: buildResult.buildDurationMs,
            // A gate failure runs before any image exists, so it returns an
            // empty tag: only a real tag overwrites the release's own, and
            // a failed gate leaves the row's reference intact.
            ...(buildResult.imageTag ? { imageTag: buildResult.imageTag } : {}),
            // The port the app really listens on. Traefik routes to this,
            // not to the project type's default.
            runtimePort: buildResult.port ?? null,
            // The gate's report, redacted: no value-shaped field survives
            // into the row, so a past result can be traced to the commit
            // and config it checked without ever carrying a secret.
            ...(envValidation
              ? {
                  envValidation: redactReport(
                    envValidation,
                  ) as unknown as Prisma.InputJsonValue,
                }
              : {}),
          },
        });
      }

      if (deployResult.success) {
        // The image exists and the version is running (or just cut over):
        // what is left is verification and the promotion, never "will it
        // build". That is the line the queue strip reports past.
        await recordStage(this.prisma, deploymentId, 'built');
        if (blueGreen && buildConfig?.autoPromote === false) {
          // A verified candidate its owner chose to promote BY HAND: it
          // holds the lane at this stage until the promote verb moves it.
          // The lane STAYS held on purpose — nothing queues behind this
          // that would break, and a newer trigger coalesces the way the
          // queue already knows how.
          await recordStage(this.prisma, deploymentId, 'awaiting-promotion');
          await this.emit(
            deploymentId,
            projectId,
            userId,
            'deployments.deployment.verified',
            { deploymentUrl: deployResult.deploymentUrl },
          );
          this.logger.log(
            `[runner] ${deploymentId} verified — holding the lane for manual promotion`,
          );
          return;
        }
        await this.completeCutover(
          deploymentId,
          projectId,
          userId,
          deployResult.deploymentUrl,
        );
      } else if (deployResult.error === CANCELLED_AT_BOUNDARY) {
        // The operator cancelled a build that was still running, and the
        // pipeline stopped at its own boundary: no container started, the
        // candidate (if one was exported) was never routed, and production
        // is exactly what it was. The row settles as a CANCELLATION — what
        // it was — not as a failure, and the lane moves on behind it.
        await this.settleCancelled(
          deploymentId,
          projectId,
          userId,
          'Cancelled at the build boundary — no container started; production was untouched',
        );
      } else {
        if (blueGreen) {
          // The candidate failed its gate. It is unrouted — tearing it
          // down changes nothing in production, and leaving a failed
          // candidate running is only disk the GC would have to find.
          const candidateName = deploymentContainerName(
            deployment.project?.slug ?? '',
            deploymentId,
          );
          await this.dockerLifecycle.teardown(candidateName).catch((err) =>
            this.logger.warn(
              `[runner] Failed-candidate teardown of ${candidateName} failed: ${
                err instanceof Error ? err.message : String(err)
              }`,
            ),
          );
        }
        await this.markFailed(
          deploymentId,
          projectId,
          deployResult.error || 'Deploy failed',
        );
      }
    } catch (err) {
      // The in-memory log lines were debounced; a pending flush would race
      // the failure line that markFailed is about to append. Flush what the
      // build said, clear the timer, then let the failure be recorded.
      if (flushTimer) clearTimeout(flushTimer);
      await flushLogs().catch(() => {});
      throw err;
    } finally {
      releaseSlot();
      // The lease stops being renewed the moment the loop stops driving:
      // whatever settled the build, this process no longer owns the lane
      // for longer than the last renewal says it does.
      clearInterval(leaseRenewal);
      // The claim is released with the build: whatever settled it (success,
      // failure, cancel, the slot giving back), this process no longer owns
      // it, and the waker may take the wheel again.
      this.inFlight.delete(deploymentId);
    }
  }

  /**
   * A build stopped at its own cancel boundary: the operator asked, the
   * pipeline answered between stages, and nothing was half done. The row
   * settles as a cancellation — the word that says what happened — with
   * the lane released behind it, the way a failure releases it.
   */
  private async settleCancelled(
    deploymentId: string,
    projectId: string,
    userId: string,
    reason: string,
  ): Promise<void> {
    await this.prisma.deployment.update({
      where: { id: deploymentId },
      data: {
        status: 'CANCELLED',
        completedAt: new Date(),
        failureReason: reason,
        // The request is answered: the flag that armed the boundaries is
        // spent, and a row that cannot be cancelled again carries none.
        cancelRequestedAt: null,
      },
    });
    await recordStage(this.prisma, deploymentId, 'cancelled', reason);
    await this.releaseDomainOwnership(deploymentId, projectId);
    await this.releaseActivePointer(projectId, deploymentId);
    await this.emit(
      deploymentId,
      projectId,
      userId,
      'deployments.deployment.cancelled',
      { reason },
    );
    await this.wakeQueue(projectId);
  }

  /**
   * Put a lane-busy deployment into the queue: the state is the reason —
   * it is waiting, for THIS deployment, in position N. Nothing here is a
   * guess a person would have to make: the row says it.
   */
  private async enqueueWaiting(
    deploymentId: string,
    projectId: string,
    userId: string,
    active: { id: string },
  ): Promise<void> {
    const position =
      (await this.prisma.deployment.count({
        where: {
          projectId,
          status: 'QUEUED',
          createdAt: { lte: new Date() },
        },
      })) + 1;
    this.logger.log(
      `[worker] ${deploymentId} queued behind ${active.id} (position ${position})`,
    );
    await this.prisma.deployment.update({
      where: { id: deploymentId },
      data: { status: 'QUEUED' },
    });
    await recordStage(
      this.prisma,
      deploymentId,
      'waiting',
      `Waiting for deployment ${active.id.slice(0, 8)} to finish`,
    );
    await this.emit(
      deploymentId,
      projectId,
      userId,
      'deployments.deployment.queued',
      { waitingFor: active.id, position },
    );
  }

  /**
   * A deployment that failed, recorded everywhere the failure is read.
   *
   * The status says it failed; the **reason says why** — the error is
   * written to the row's own `failureReason`, onto its timeline, and
   * appended to the release's stored log (scrubbed of credentials first),
   * so a person opening the deployment reads the reason where they are
   * already looking, not only in the api's own logs.
   *
   * When `releaseLock` is false the caller already owns the lane release —
   * a settle inside a cutover that releases it on its own.
   */
  async markFailed(
    deploymentId: string,
    projectId: string,
    error: string,
    releaseLock = true,
  ) {
    const safe = scrubSecrets(error);
    // WHAT kind of failure this was, alongside the words that say what:
    // a retry policy and a 3am person both read the class, not the prose.
    const failureClass = classifyFailure(safe);
    await this.prisma.deployment.update({
      where: { id: deploymentId },
      data: {
        status: 'FAILED',
        completedAt: new Date(),
        failureClass,
        // A pending cancel that a failure beat to the wall is spent: the
        // row is settled either way, and a settled row carries no request.
        cancelRequestedAt: null,
      },
    });
    await recordStage(this.prisma, deploymentId, 'failed', safe);

    try {
      const deployment = await this.prisma.deployment.findUnique({
        where: { id: deploymentId },
        select: { releaseId: true },
      });
      if (deployment?.releaseId) {
        const release = await this.prisma.release.findUnique({
          where: { id: deployment.releaseId },
          select: { buildLogs: true },
        });
        const line = `[error] ${safe}`;
        const existing = release?.buildLogs ?? '';
        await this.prisma.release.update({
          where: { id: deployment.releaseId },
          data: { buildLogs: existing ? `${existing}\n${line}` : line },
        });
        void this.emit(
          deploymentId,
          projectId,
          '',
          'deployments.deployment.log',
          { line },
        );
      }
    } catch {
      /* never fail a failure report */
    }

    await this.emit(
      deploymentId,
      projectId,
      '',
      'deployments.deployment.failed',
      { error: safe },
    );
    // A failed deployment owns no names: whatever was attached to it at
    // creation follows the surviving version again, and the routers are
    // republished so the live edge never learns of the failure.
    await this.releaseDomainOwnership(deploymentId, projectId);
    if (releaseLock) {
      await this.releaseActivePointer(projectId, deploymentId);
      // The lane just moved: whatever was waiting behind it can go now.
      // A failure settles the lane exactly the way a success does — the
      // queue does not sit until the next restart.
      await this.wakeQueue(projectId);
    }
  }

  /**
   * Clean up the previous successful deployment's container and image.
   * We stop+remove the old container so Traefik stops routing to it, and
   * remove the old image to free disk space. We keep the DB record for
   * rollback history (rollback re-deploys from the stored imageTag).
   *
   * NOTE: we only remove the image — the GC service handles broader cleanup.
   * Rollback still works because it re-deploys an existing image; if the
   * image was GC'd, the user needs to rebuild.
   */
  private async cleanupPreviousDeployment(
    projectId: string,
    newDeploymentId: string,
    projectSlug: string,
  ): Promise<void> {
    try {
      // Find the previous successful deployment (before this one)
      const previous = await this.prisma.deployment.findFirst({
        where: {
          projectId,
          status: 'SUCCESS',
          id: { not: newDeploymentId },
        },
        orderBy: { createdAt: 'desc' },
        include: { release: true },
      });

      if (!previous || !projectSlug) return;

      const oldContainerName = deploymentContainerName(
        projectSlug,
        previous.id,
      );
      this.logger.log(
        `[worker] Cleaning up previous deployment ${previous.id} (container: ${oldContainerName})`,
      );

      // Stop + remove the old container
      await this.dockerLifecycle.teardown(oldContainerName);

      // Keep the record as SUCCESS. It DID succeed — it was simply replaced
      // by a newer deployment, which is not the same thing as being rolled
      // back. Marking it ROLLED_BACK also broke rollback itself: the
      // rollback lookup filters on status SUCCESS, so the deployment a user
      // wanted to roll back to was no longer findable.
      // ProjectSettings.activeDeploymentId says which deployment is live.

      // Note: we DON'T docker rmi the old image here — the GC service handles
      // image removal based on what's still referenced. This keeps rollback
      // working for at least one version back.
    } catch (err) {
      // Cleanup failure shouldn't fail the deployment
      this.logger.warn(
        `[worker] Previous deployment cleanup failed (non-fatal): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private decryptEnvVars(envVars: { key: string; value: string }[]) {
    return envVars.map(({ key, value }) => {
      try {
        return { key, value: this.cryptoService.decrypt(value) };
      } catch {
        return { key, value };
      }
    });
  }

  private parseSource(deployment: any, credentials?: string) {
    // The source is encoded into release.sourceUrl at creation time:
    //   git:     the raw URL
    //   archive: "archive://<bucketId>/<objectKey>"
    // The optional dockerfilePath is appended as a query param "?dockerfile=<path>"
    // for both source types (it was previously dropped, so custom Dockerfile
    // paths never reached the build runner). A "?sha=<commit>" alongside it
    // names the exact commit to build — CI rebuilding a known SHA.
    // `credentials` (resolved by the caller from the owner's GitHub connection)
    // is threaded into git sources so private repos clone without prompting.
    const release = deployment.release;
    if (!release)
      return { type: 'git' as const, url: '', branch: 'main', credentials };

    const rawUrl: string = release.sourceUrl || '';
    const dockerfilePath = this.extractQuery(rawUrl, 'dockerfile');
    const sha = this.extractQuery(rawUrl, 'sha');

    // Archive source
    const archiveMatch = rawUrl.match(/^archive:\/\/([^/]+)\/(.+?)(?:\?.*)?$/);
    if (archiveMatch) {
      return {
        type: 'archive' as const,
        archiveBucketId: archiveMatch[1],
        archiveObjectKey: archiveMatch[2],
        dockerfilePath,
      };
    }

    // Git source — strip any query string before passing the URL to git clone.
    const gitUrl = rawUrl.split('?')[0];
    if (gitUrl)
      return {
        type: 'git' as const,
        url: gitUrl,
        branch: release.branch || 'main',
        dockerfilePath,
        sha,
        credentials,
      };
    // Fallback: platform-level sourceRepo from cloned projects
    const project = deployment.project;
    if (project?.sourceRepo)
      return {
        type: 'git' as const,
        url: project.sourceRepo,
        branch: release.branch || 'main',
        dockerfilePath,
        credentials,
      };
    return {
      type: 'git' as const,
      url: '',
      branch: release.branch || 'main',
      dockerfilePath,
      credentials,
    };
  }

  /** Extract a query param from a URL-like string. Returns undefined if absent. */
  private extractQuery(url: string, key: string): string | undefined {
    const qIndex = url.indexOf('?');
    if (qIndex === -1) return undefined;
    const params = new URLSearchParams(url.slice(qIndex + 1));
    const val = params.get(key);
    return val ?? undefined;
  }

  /**
   * The queue's own read-only view, for the dashboard's strip: what holds
   * the lane, what the scheduler is doing, and how much is waiting. It is
   * a snapshot — it reads the lane and counts the queue, and it writes
   * nothing, so a poll of it can never move the queue it is describing.
   */
  async queueSnapshot(
    projectId: string,
  ): Promise<{
    lane: {
      occupant: { id: string; status: string; stage: string | null } | null;
      occupantStage: string | null;
      leaseUntil: string | null;
      driver: string | null;
      leaseState: 'live' | 'stale' | 'free';
    };
    scheduler: {
      lastWatchAt: string | null;
      nextWatchAt: string | null;
      healthy: boolean;
    };
    counts: {
      queued: number;
      building: number;
      deploying: number;
      awaitingPromotion: number;
      succeeded24h: number;
      failed24h: number;
      oldestWaitingMs: number;
    };
  }> {
    const settings = await this.prisma.projectSettings.findUnique({
      where: { projectId },
    });
    const occupantId = settings?.activeDeploymentId ?? null;
    let occupant: { id: string; status: string; stage: string | null } | null = null;
    let occupantStage: string | null = null;
    if (occupantId) {
      const row = await this.prisma.deployment.findUnique({
        where: { id: occupantId },
        select: { id: true, status: true, stage: true },
      });
      occupant = row ? { id: row.id, status: row.status, stage: row.stage ?? null } : null;
      occupantStage = row?.stage ?? null;
    }
    // The lane's own lease, read the way the waker reads it: a deadline in
    // the future is live, a lapsed (or absent) one is stale, and a lane
    // with no occupant is free. The occupant's settled status overrides —
    // a SUCCESS or FAILED holder is not "stale", it is simply done.
    const leaseUntil = settings?.laneLeaseUntil ?? null;
    const settled =
      occupant &&
      ['SUCCESS', 'FAILED', 'CANCELLED', 'SUPERSEDED', 'STOPPED', 'ROLLED_BACK'].includes(
        occupant.status,
      );
    const leaseState: 'live' | 'stale' | 'free' = !occupant
      ? 'free'
      : settled
        ? 'free'
        : leaseUntil instanceof Date && leaseUntil.getTime() > Date.now()
          ? 'live'
          : 'stale';

    const now = new Date();
    const dayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const [queued, building, deploying, awaitingPromotion, succeeded24h, failed24h, oldest] =
      await Promise.all([
        this.prisma.deployment.count({ where: { projectId, status: 'QUEUED' } }),
        this.prisma.deployment.count({ where: { projectId, status: 'BUILDING' } }),
        this.prisma.deployment.count({ where: { projectId, status: 'DEPLOYING' } }),
        this.prisma.deployment.count({
          where: { projectId, status: 'DEPLOYING', stage: 'awaiting-promotion' },
        }),
        this.prisma.deployment.count({
          where: { projectId, status: 'SUCCESS', completedAt: { gte: dayAgo } },
        }),
        this.prisma.deployment.count({
          where: { projectId, status: 'FAILED', completedAt: { gte: dayAgo } },
        }),
        this.prisma.deployment.findFirst({
          where: { projectId, status: 'QUEUED' },
          orderBy: { createdAt: 'asc' },
          select: { createdAt: true },
        }),
      ]);

    return {
      lane: {
        occupant,
        occupantStage,
        leaseUntil: leaseUntil instanceof Date ? leaseUntil.toISOString() : null,
        driver: settings?.laneDriver ?? null,
        leaseState,
      },
      scheduler: {
        lastWatchAt: this.lastWatchAt?.toISOString() ?? null,
        nextWatchAt: this.nextWatchAt?.toISOString() ?? null,
        // Healthy: it has ticked at least once, and its last run ended
        // clean (no two-failure streak). A fresh boot is not "unhealthy"
        // — it simply has not ticked yet, and that reads as healthy=true
        // only once the first tick lands.
        healthy: this.watchFailureStreak === 0,
      },
      counts: {
        queued,
        building,
        deploying,
        awaitingPromotion,
        succeeded24h,
        failed24h,
        oldestWaitingMs: oldest ? now.getTime() - oldest.createdAt.getTime() : 0,
      },
    };
  }

  async releaseActivePointer(projectId: string, deploymentId: string) {
    await this.prisma.projectSettings.updateMany({
      where: { projectId, activeDeploymentId: deploymentId },
      data: {
        activeDeploymentId: null,
        // The lane is free: the lease and the driver's name go with it, or
        // a later reader sees a deadline that belongs to nobody.
        laneLeaseUntil: null,
        laneDriver: null,
      },
    });
  }

  private emit(
    deploymentId: string,
    projectId: string,
    userId: string,
    type: string,
    payload: Record<string, any>,
  ) {
    void this.eventService.emit(
      type as any,
      projectId,
      { deploymentId, ...payload },
      {
        actorId: userId || undefined,
        actorType: 'user',
        resourceType: 'deployment',
        resourceId: deploymentId,
      },
    );
  }
}
