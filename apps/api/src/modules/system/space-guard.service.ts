/**
 * SpaceGuardService — automatic disk-space management for the platform host.
 *
 * The incident this exists for: a background prune ran `docker system prune`
 * and `docker container prune` unfiltered while the infra stack was briefly
 * down after a daemon restart, and it swept the NATS / Stalwart / Loki /
 * Promtail / Prometheus containers away. Everything since has to stay
 * within the same safety rule, and this service is where that rule lives
 * so it cannot drift apart across the GC, the manual reclaim button and
 * the cron maintenance script:
 *
 *   - Only reclamation is disk-usage-triggered, never scheduled blind.
 *   - The sweeps are targeted:
 *       * `docker image prune -f`            — dangling (untagged) layers only.
 *       * `docker buildx prune -f --max-used-space N` — capped cache; the
 *         most-recently-used N GB stay, so builds are not cold.
 *       * `docker container prune -f --filter "until=1h" --filter "label=fidscript.deployment"`
 *         — deployment orphans only. Every app deployment container is
 *         labelled `fidscript.deployment=true` at creation (buildRunArgs);
 *         platform infra containers use underscores (fidscript_nats, ...)
 *         and never carry that label, so they can never match. The `name=`
 *         filter an earlier version used is not a valid `container prune`
 *         filter (only until/label/running/paused/exited/stopped/all are),
 *         so that sweep silently failed every pass. Stopped infra
 *         containers are left alone: an operator may have stopped one
 *         deliberately.
 *       * `docker network prune -f`          — networks nothing references.
 *   - What it never touches: volumes, tagged images, running containers,
 *     or any stopped container that is not a deployment orphan.
 *
 * Thresholds (all overridable by env):
 *   SPACING_GUARD_INTERVAL_HOURS   check frequency, default 2
 *   DOCKER_SPACE_RECLAIM_PCT       run the sweep when usage ≥ this, default 80
 *   DOCKER_SPACE_ALERT_PCT         Telegram alert when still ≥ after sweep, default 90
 *   BUILDX_CACHE_MAX_USED_GB      cache cap, default 4
 */
import { Injectable, Logger, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { exec } from 'child_process';
import { promisify } from 'util';

// Async on purpose: the sync exec would block the event loop for up to
// 5 minutes per sweep step while the daemon is slow — on this host that
// wedged every in-flight request, including the API's own health probe.
const execAsync = promisify(exec);

@Injectable()
export class SpaceGuardService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SpaceGuardService.name);
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private config: ConfigService) {}

  onModuleInit() {
    // First pass settles in after the app comes up; then on the interval.
    setTimeout(() => this.runGuard().catch((err) => {
      this.logger.warn(`Space guard pass failed: ${err instanceof Error ? err.message : String(err)}`);
    }), 90_000);
    const intervalMs =
      (Number(this.config.get('SPACING_GUARD_INTERVAL_HOURS')) || 2) * 60 * 60 * 1000;
    this.timer = setInterval(() => {
      this.runGuard().catch((err) => {
        this.logger.warn(`Space guard pass failed: ${err instanceof Error ? err.message : String(err)}`);
      });
    }, intervalMs);
    this.logger.log(`Space guard scheduled (every ${intervalMs / 3600_000}h)`);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /**
   * One guard pass: measure, and only when the disk is over the reclaim
   * threshold run the targeted sweeps. The verdict (usage before/after and
   * what was swept) is always logged; a Telegram alert goes out when the
   * sweep could not get the disk back under the alert threshold — that is
   * the state where the growth is data (volumes, databases) and only a
   * human can decide what to give up.
   */
  async runGuard(): Promise<{ usedPercent: number; reclaimed: boolean; alerted: boolean }> {
    const before = await this.readDiskPercent();
    const reclaimPct = Number(this.config.get('DOCKER_SPACE_RECLAIM_PCT') ?? 80);
    const alertPct = Number(this.config.get('DOCKER_SPACE_ALERT_PCT') ?? 90);
    if (before === 0 || before < reclaimPct) {
      return { usedPercent: before, reclaimed: false, alerted: false };
    }

    this.logger.log(`Space guard: disk at ${before}% (≥ ${reclaimPct}%) — running targeted sweep`);
    const capGib = Number(this.config.get('BUILDX_CACHE_MAX_USED_GB') ?? 4) || 4;
    const sweeps: Array<{ what: string; cmd: string }> = [
      { what: 'dangling images', cmd: 'docker image prune -f' },
      {
        what: `build cache (keeping ≤ ${capGib}G recent)`,
        cmd: `docker buildx prune -f --max-used-space ${capGib}G`,
      },
      {
        // Deployment orphans only — see the class comment for why the label
        // filter is the safety rule. At disk-fire this sweep may take a
        // still-retained blue-green predecessor (they cannot be re-labelled
        // after creation, so there is no filter that can save them here):
        // the cost is that a fast `docker start` rollback degrades to the
        // stored-image redeploy. The image itself survives — both sweeps
        // only ever take dangling/untagged image layers, and the GC
        // keeps every referenced fidscript/* tag — so rollback still
        // works, just through a re-run instead of a start.
        what: 'stopped deployment orphans (>1h)',
        cmd: 'docker container prune -f --filter "until=1h" --filter "label=fidscript.deployment"',
      },
      { what: 'unused networks', cmd: 'docker network prune -f' },
    ];
    const results: string[] = [];
    for (const step of sweeps) {
      try {
        const { stdout } = await execAsync(step.cmd, { timeout: 300_000 });
        const out = stdout.toString().trim().split('\n').pop() || 'done';
        results.push(`${step.what}: ${out}`);
      } catch (err) {
        results.push(`${step.what}: failed (${err instanceof Error ? err.message : String(err)})`);
      }
    }

    const after = await this.readDiskPercent();
    this.logger.log(
      `Space guard: disk ${before}% → ${after}%. ${results.join(' | ')}`,
    );
    if (after >= alertPct) {
      const message = `[space] Root disk is at ${after}% after a targeted sweep — the rest is data growth (volumes, databases, retained images). Free space by hand or the machine will stop.`;
      this.logger.error(message);
      await this.notifyTelegram(message);
      return { usedPercent: after, reclaimed: true, alerted: true };
    }
    return { usedPercent: after, reclaimed: true, alerted: false };
  }

  /** Root filesystem usage as a whole percentage; 0 when unreadable. */
  private async readDiskPercent(): Promise<number> {
    try {
      const { stdout } = await execAsync('df -B1 -P /', { timeout: 5000 });
      const lines = stdout.toString().split('\n');
      const cols = (lines[1] ?? '').trim().split(/\s+/);
      const total = Number(cols[1] ?? 0);
      const used = Number(cols[2] ?? 0);
      return total ? Math.round((used / total) * 100) : 0;
    } catch {
      return 0;
    }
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
      this.logger.warn(`Space guard Telegram alert failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
