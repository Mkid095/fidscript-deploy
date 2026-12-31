/**
 * DeploymentGcService — scheduled garbage collection for deployment resources.
 *
 * Runs every 6 hours to:
 *  1. Prune unreferenced fidscript/* images (keeps images for running containers)
 *  2. Prune dangling images from failed builds
 *  3. Prune BuildKit cache (the #1 disk consumer — can grow to 25+ GB)
 *  4. Prune orphaned stopped containers older than 1 hour
 *
 * Also exposes `gcNow()` for manual/on-demand cleanup.
 *
 * On a 96 GB disk that was 78% full, this reclaims ~60-67 GB on first run.
 */
import { Injectable, Logger, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { exec } from 'child_process';
import { DockerLifecycleService } from './docker-lifecycle.service';
import { DeploymentPromotionService } from './deployment-promotion.service';
import { RegistryGcService } from './registry-gc.service';
import { PrismaService } from '@/prisma/prisma.service';

const GC_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 hours
const MAX_BUILDCACHE_AGE_HOURS = 24; // prune build cache older than 24h

@Injectable()
export class DeploymentGcService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DeploymentGcService.name);
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private lifecycle: DockerLifecycleService,
    private prisma: PrismaService,
    private config: ConfigService,
    private promotion: DeploymentPromotionService,
    private registryGc: RegistryGcService,
  ) {}

  onModuleInit() {
    // Run an initial GC 60s after startup (let the app settle first)
    setTimeout(() => this.runGc().catch(err => {
      this.logger.error(`Initial GC failed: ${err.message}`);
    }), 60_000);

    // Schedule recurring GC
    this.timer = setInterval(() => {
      this.runGc().catch(err => {
        this.logger.error(`Scheduled GC failed: ${err.message}`);
      });
    }, GC_INTERVAL_MS);

    this.logger.log(`Deployment GC scheduled (every ${GC_INTERVAL_MS / 3600000}h)`);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /**
   * Collect all image tags that are currently "active" — i.e., referenced by
   * a successful deployment that still has a running container, OR by the
   * most recent deployment per project (for quick rollback).
   */
  private async getActiveImageTags(): Promise<string[]> {
    const keep: string[] = [];

    // Keep the latest successful deployment's image per project (for rollback)
    const projects = await this.prisma.project.findMany({
      select: { id: true },
    });
    for (const p of projects) {
      const latest = await this.prisma.deployment.findFirst({
        where: { projectId: p.id, status: 'SUCCESS' },
        orderBy: { createdAt: 'desc' },
        include: { release: true },
      });
      if (latest?.release?.imageTag) keep.push(latest.release.imageTag);
    }

    // Keep a drained predecessor's image while its rollback window runs:
    // a fast rollback finds its container stopped, and a rollback that
    // outlives the container still re-runs the stored tag.
    const { protectedImages } = await this.promotion.retentionWindows();
    keep.push(...protectedImages);

    return [...new Set(keep)]; // dedupe
  }

  /**
   * Run garbage collection. Safe to call at any time.
   * Also truncates old build logs from the DB to prevent Postgres bloat.
   */
  async runGc(): Promise<{
    imagesFreed: number;
    cacheFreedMB: number;
    logsTruncated: number;
    registry: { skipped: boolean; deletedTags: number; blobsGced: boolean };
  }> {
    this.logger.log('Starting deployment GC…');
    const keepImages = await this.getActiveImageTags();
    this.logger.debug(`Keeping ${keepImages.length} active image(s): ${keepImages.join(', ') || 'none'}`);

    // The blue-green retention, in one read: which images stay, which
    // expired containers the GC may remove, and the age the blanket
    // container prune must not cross (a drained predecessor is a rollback
    // target, not an orphan — but it cannot be labelled after creation).
    let untilMinutes = 60;
    let imagesFreed = 0;
    let cacheFreedMB = 0;
    try {
      const retention = await this.promotion.retentionWindows();
      untilMinutes = retention.untilMinutes;
      const gc = this.lifecycle.gc(keepImages, true, untilMinutes);
      imagesFreed = gc.imagesFreed;
      cacheFreedMB = gc.cacheFreedMB;

      // The explicit pass: a predecessor whose rollback window has ACTUALLY
      // expired is the only stopped container this GC may remove.
      await this.lifecycle.removeRetired(retention.expiredContainers);
    } catch (err) {
      this.logger.warn(`Retired-container sweep failed: ${err instanceof Error ? err.message : String(err)}`);
    }

    // Archive old build logs: keep the record, but only the tail — the end
    // of a log is where the build actually stopped (the error), so amputating
    // the beginning (the old LEFT() did exactly that) destroyed the one part
    // a debugger needs. A marker says the head is no longer stored.
    let logsTruncated = 0;
    try {
      const cutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
      const result = await this.prisma.$executeRaw`
        UPDATE projects.releases
        SET "buildLogs" = E'…(earlier log lines were archived after 7 days)' || RIGHT("buildLogs", 5000)
        WHERE "buildLogs" IS NOT NULL
          AND LENGTH("buildLogs") > 5000
          AND created_at < ${cutoff}
          AND "buildLogs" NOT LIKE '%earlier log lines were archived%'
      `;
      logsTruncated = result;
      if (logsTruncated > 0) {
        this.logger.log(`Archived the head of ${logsTruncated} old build log(s), keeping the last 5000 chars`);
      }
    } catch (err) {
      this.logger.warn(`Build log truncation failed: ${err instanceof Error ? err.message : String(err)}`);
    }

    // The registry mirror: hand it back to the same active set the local GC
    // just settled on, and reclaim the stale builds that pushed their way in.
    // A registry the platform does not pull from must not outgrow the
    // platform's own retention, or every deploy slowly fills the disk.
    let registry = { skipped: true, deletedTags: 0, blobsGced: false };
    try {
      registry = await this.registryGc.reclaimStaleBuilds(new Set(keepImages));
    } catch (err) {
      this.logger.warn(`Registry retention failed: ${err instanceof Error ? err.message : String(err)}`);
    }

    this.logger.log(
      `GC complete: ${imagesFreed} image(s) removed, ${cacheFreedMB}MB cache freed, ` +
        `${logsTruncated} log(s) truncated; registry ${registry.skipped ? 'skipped' : `${registry.deletedTags} tag(s) removed, blobs gc'd=${registry.blobsGced}`}`,
    );

    // A GC that frees nothing while the disk keeps climbing is the early
    // warning: the data (volumes, databases, images the GC must keep) is
    // what is growing, and no prune will save the machine. Say so.
    await this.alertIfDiskHigh();

    return { imagesFreed, cacheFreedMB, logsTruncated, registry };
  }

  /**
   * The disk watermark. Reclaimable space is a moving target — the machine
   * is in danger when the root filesystem is nearly full AND there is
   * nothing left to reclaim, so the GC says so loudly and, when Telegram
   * is configured, says it to the operator too.
   */
  private async alertIfDiskHigh(): Promise<void> {
    const threshold = Number(this.config.get<string>('DOCKER_SPACE_ALERT_PCT', '90'));
    let percent = 0;
    // Callback-based: a blocking execSync here would stall the event loop on
    // every GC tick when the shell/disk is slow.
    const out = await new Promise<string>((resolve) => {
      exec('df -B1 -P /', { timeout: 5000 }, (err, stdout) =>
        resolve(err ? '' : stdout.toString()),
      );
    });
    if (out) {
      const lines = out.split('\n');
      const cols = (lines[1] ?? '').trim().split(/\s+/);
      const total = Number(cols[1] ?? 0);
      const used = Number(cols[2] ?? 0);
      percent = total ? Math.round((used / total) * 100) : 0;
    }
    if (percent < threshold) return;

    const message = `[space] Root disk is at ${percent}% — reclaimable Docker space is already swept, this is data growth (volumes, databases, retained images). Free space by hand or the machine will stop.`;
    this.logger.error(message);
    await this.notifyTelegram(message);
  }

  private async notifyTelegram(message: string): Promise<void> {
    const token = this.config.get<string>('TELEGRAM_BOT_TOKEN');
    const chatId = this.config.get<string>('TELEGRAM_CHAT_ID');
    if (!token || !chatId) return;
    try {
      await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text: `🗜️ ${message}`, parse_mode: 'Markdown' }),
      });
    } catch (err) {
      this.logger.warn(`Space alert Telegram failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
