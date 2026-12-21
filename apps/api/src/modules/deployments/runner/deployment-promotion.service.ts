import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '@/prisma/prisma.service';
import { DockerLifecycleService } from './docker-lifecycle.service';
import { deploymentContainerName } from './container-name';
import { recordStage } from './stage-log';

/**
 * DeploymentPromotionService — the blue-green half of the cutover's cleanup.
 *
 * Where the recreate path tears the predecessor down the moment the flip
 * lands (downtime is its contract), the blue-green path DRAINS it: in-flight
 * connections get the project's drain window to finish, the container is
 * stopped and tagged, and its retirement is pinned to the row. Nothing is
 * removed — inside the rollback window, rolling back is `docker start` of
 * the stopped container, and the GC's retention queries in here are the
 * only thing that ever takes it.
 */
@Injectable()
export class DeploymentPromotionService {
  private readonly logger = new Logger(DeploymentPromotionService.name);

  constructor(
    private prisma: PrismaService,
    private lifecycle: DockerLifecycleService,
  ) {}

  /**
   * Drain the predecessor of a just-promoted deployment: stop it with the
   * project's drain window, tag it retired so the blanket sweepers leave
   * it alone, and pin the retirement to the row — the rollback window runs
   * from this timestamp, not from the cutover's.
   */
  async drainPredecessor(
    projectId: string,
    newDeploymentId: string,
    projectSlug: string,
  ): Promise<void> {
    try {
      // The new row carries the marker: its timeline says the promotion
      // is not done until the predecessor is drained and parked.
      await recordStage(this.prisma, newDeploymentId, 'draining');

      const previous = await this.prisma.deployment.findFirst({
        where: { projectId, status: 'SUCCESS', id: { not: newDeploymentId } },
        orderBy: { createdAt: 'desc' },
        include: { release: true },
      });
      if (!previous || !projectSlug) return;

      const buildConfig = await this.prisma.buildConfig.findUnique({
        where: { projectId },
      });
      const drainSeconds = buildConfig?.drainSeconds ?? 30;

      const oldContainerName = deploymentContainerName(projectSlug, previous.id);
      this.logger.log(
        `[promotion] Draining predecessor ${previous.id} (container: ${oldContainerName}, ${drainSeconds}s) — kept for the rollback window`,
      );
      // A predecessor that is already gone (project rebuilt, manual teardown)
      // still gets its retirement recorded: the window is about the ROW, and
      // a rollback that finds no container re-deploys the image instead.
      await this.lifecycle.drain(oldContainerName, drainSeconds);
      await this.prisma.deployment.update({
        where: { id: previous.id },
        data: { retiredAt: new Date() },
      });
      await recordStage(this.prisma, previous.id, 'retired', undefined);
    } catch (err) {
      // Draining the predecessor must never undo the flip that already ran:
      // worst case the old container keeps answering its own router until
      // the recreate path or the GC takes it — production is on the new one.
      this.logger.warn(
        `[promotion] Predecessor drain failed (non-fatal): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * The GC's retention view over every retired predecessor, one pass:
   *
   *  - `protectedImages` — the image of a retirement still inside its
   *    project's rollback window. The image sweep must keep them, because
   *    a fast rollback that finds its container already swept still re-runs
   *    the stored tag.
   *  - `expiredContainers` — the stopped containers whose windows have
   *    actually elapsed: the only things the GC is ever allowed to `rm`.
   *  - `untilMinutes` — the age the GC's blanket container prune must not
   *    cross: a drained predecessor cannot be labelled after creation, so
   *    the blanket sweep keeps every stopped deployment container younger
   *    than the oldest still-retained retirement. The default (60) stands
   *    when nothing is retained.
   *
   * The window is the project's own (`rollbackWindowMinutes`, default 30):
   * a long-retained project is a project that decided its rollbacks matter.
   */
  async retentionWindows(): Promise<{
    protectedImages: string[];
    expiredContainers: string[];
    untilMinutes: number;
  }> {
    const retired = await this.prisma.deployment.findMany({
      where: { retiredAt: { not: null } },
      select: {
        id: true,
        projectId: true,
        retiredAt: true,
        project: { select: { slug: true } },
        release: { select: { imageTag: true } },
      },
    });
    if (retired.length === 0) return { protectedImages: [], expiredContainers: [], untilMinutes: 60 };

    const windows = new Map<string, number>();
    const buildConfigs = await this.prisma.buildConfig.findMany({
      where: { projectId: { in: retired.map((d) => d.projectId) } },
      select: { projectId: true, rollbackWindowMinutes: true },
    });
    for (const c of buildConfigs) windows.set(c.projectId, c.rollbackWindowMinutes ?? 30);

    const now = Date.now();
    const protectedImages = new Set<string>();
    const expiredContainers: string[] = [];
    let oldestProtectedAgeMs = 0;
    for (const d of retired) {
      const windowMs = (windows.get(d.projectId) ?? 30) * 60_000;
      const stillRetained = d.retiredAt!.getTime() + windowMs >= now;
      if (stillRetained) {
        if (d.release?.imageTag) protectedImages.add(d.release.imageTag);
        // The oldest still-retained retirement is what the blanket prune's
        // `until` must not cross: a stopped container younger than it is a
        // live rollback target, not an orphan.
        oldestProtectedAgeMs = Math.max(
          oldestProtectedAgeMs,
          now - d.retiredAt!.getTime(),
        );
      } else if (d.project.slug) {
        expiredContainers.push(deploymentContainerName(d.project.slug, d.id));
      }
    }
    // The `until` the blanket sweep may not cross: at least the default
    // hour, and at least the age of the oldest retained predecessor (plus
    // a margin so the sweep that runs a minute later still respects it).
    const untilMinutes = Math.max(
      60,
      Math.ceil(oldestProtectedAgeMs / 60_000) + 5,
    );
    return {
      protectedImages: [...protectedImages],
      expiredContainers,
      untilMinutes,
    };
  }
}
