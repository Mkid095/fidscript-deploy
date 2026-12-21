/**
 * EmailWarmupService — advances the per-domain daily-send limit of new domains.
 *
 * A freshly authenticated domain warms up: its `EmailWarmup.currentDailyLimit`
 * starts small and steps up toward `targetDailyLimit` while delivery stays
 * clean. The reputation engine already READS this limit for quarantined tiers
 * (EmailReputationStoreService.getWarmupDailyLimit); nothing ever advanced it
 * before, so a quarantined domain stayed at limit 0 forever.
 *
 * Rules (per warmup row, checked each pass):
 *   - advance when the last N hours sent >= 50% of the current limit with a
 *     bounce rate under 5% and no emergency stop / block tier;
 *   - hold when volume is low (a quiet domain is not a risk — but it also is
 *     not proving anything);
 *   - step up by 50% of the remaining headroom, floored at +10 sends/day,
 *     so a fresh domain climbs ~0 → 500 → 750 → 1000 in three clean cycles.
 *
 * Idempotent; each pass writes at most one `email.warmup_advanced` event.
 */
import { Injectable, Logger, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '@/prisma/prisma.service';
import { EventService } from '@/modules/events/event.service';

const WINDOW_HOURS = 24;
const MAX_BOUNCE_PCT_TO_ADVANCE = 5;

@Injectable()
export class EmailWarmupService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(EmailWarmupService.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private prisma: PrismaService,
    private events: EventService,
    private config: ConfigService,
  ) {}

  onModuleInit(): void {
    const intervalMs = Number(this.config.get('EMAIL_WARMUP_INTERVAL_MS', String(15 * 60 * 1000)));
    if (!Number.isFinite(intervalMs) || intervalMs <= 0) return;
    this.timer = setInterval(() => {
      void this.pass().catch((err) =>
        this.logger.error(`Warmup pass failed: ${(err as Error).message}`),
      );
    }, intervalMs);
    this.logger.log(`Email warmup sweep started (every ${Math.round(intervalMs / 60000)} min)`);
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** One pass over every active warmup row. */
  async pass(): Promise<{ advanced: Array<{ domainId: string; from: number; to: number }> }> {
    if (this.running) return { advanced: [] };
    this.running = true;
    try {
      return await this.runPass();
    } finally {
      this.running = false;
    }
  }

  private async runPass(): Promise<{ advanced: Array<{ domainId: string; from: number; to: number }> }> {
    const advanced: Array<{ domainId: string; from: number; to: number }> = [];
    const rows = await this.prisma.emailWarmup.findMany({
      where: { isActive: true, completedAt: null },
      include: { domain: { select: { id: true, domain: true, projectId: true } } },
    });
    for (const row of rows) {
      if (!row.domain) continue;
      const rep = await this.prisma.emailDomainReputation.findUnique({
        where: { domainId: row.domainId },
      });
      if (rep?.emergencyStop || rep?.tier === 'blocked') continue;
      if (row.currentDailyLimit >= row.targetDailyLimit) {
        await this.complete(row.id);
        continue;
      }

      const since = new Date(Date.now() - WINDOW_HOURS * 3_600_000);
      const domainId = row.domainId;
      // Attempts attributable to this domain (its sender identities' messages).
      const [sent, bounced] = await Promise.all([
        this.prisma.emailDeliveryAttempt.count({
          where: {
            createdAt: { gte: since },
            status: { in: ['sent', 'delivered', 'bounced'] },
            message: { senderIdentity: { domainId } },
          },
        }),
        this.prisma.emailDeliveryAttempt.count({
          where: {
            createdAt: { gte: since },
            status: { in: ['bounced', 'failed', 'dead'] },
            message: { senderIdentity: { domainId } },
          },
        }),
      ]);

      const bouncePct = sent > 0 ? (bounced / sent) * 100 : 0;
      if (bouncePct >= MAX_BOUNCE_PCT_TO_ADVANCE) {
        this.logger.log(`Warmup held for ${row.domain.domain} (bounce ${bouncePct.toFixed(1)}%)`);
        continue;
      }
      // A quiet window: nothing proved yet — hold, but only when volume is
      // meaningful enough to have hit the cap.
      const threshold = Math.max(10, Math.floor(row.currentDailyLimit * 0.5));
      if (sent < threshold) continue;

      const headroom = row.targetDailyLimit - row.currentDailyLimit;
      const step = Math.max(10, Math.floor(headroom * 0.5));
      const next = Math.min(row.targetDailyLimit, row.currentDailyLimit + step);
      await this.advance(row, next);
      advanced.push({ domainId: row.domainId, from: row.currentDailyLimit, to: next });
      this.logger.log(
        `Warmup advanced ${row.domain.domain}: ${row.currentDailyLimit} -> ${next} / ${row.targetDailyLimit}`,
      );
      await this.events.emit(
        'email.warmup_advanced',
        row.domain.projectId,
        { domain: row.domain.domain, from: row.currentDailyLimit, to: next, target: row.targetDailyLimit },
        {},
      );
    }
    return { advanced };
  }

  /** Start (or resume) warmup for a domain. Idempotent. */
  async start(domainId: string, projectId: string, targetDailyLimit = 1000): Promise<void> {
    await this.prisma.emailWarmup.upsert({
      where: { domainId },
      create: { domainId, targetDailyLimit, currentDailyLimit: 0, stage: 1 },
      update: { isActive: true, completedAt: null },
    });
    this.logger.log(`Warmup (re)started for domain ${domainId} (target ${targetDailyLimit}/day)`);
    await this.events.emit('email.warmup_started', projectId, { domainId, targetDailyLimit }, {});
  }

  private async advance(row: { id: string; stage: number; currentDailyLimit: number; targetDailyLimit: number }, next: number): Promise<void> {
    await this.prisma.emailWarmup.update({
      where: { id: row.id },
      data: {
        currentDailyLimit: next,
        stage: row.stage + 1,
        ...(next >= row.targetDailyLimit ? { isActive: false, completedAt: new Date() } : {}),
      },
    });
  }

  private async complete(warmupId: string): Promise<void> {
    await this.prisma.emailWarmup.update({
      where: { id: warmupId },
      data: { isActive: false, completedAt: new Date() },
    });
  }
}
