import {
  Injectable,
  Logger,
  OnModuleInit,
  OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '@/prisma/prisma.service';
import { EventService } from '@/modules/events/event.service';
import { MailDnsService } from '@/modules/email/dns/mail-dns.service';

/**
 * The email DNS watch — the "it stays correct" half of the setup.
 *
 * Every so often, for every email domain the platform has set up, it asks
 * the zone for the truth (MailDnsService.verifyEmailDns) and, when a
 * record has drifted — a third-party MX that crept back, a DKIM selector
 * Stalwart rotated past, an A record that was deleted — it re-runs the
 * same setup write. That is why a broken MX is a state, not an incident:
 * something always notices, and something always fixes it.
 *
 * What it deliberately does NOT do:
 *  - judge a domain it cannot see (no zone / no connection: unverifiable
 *    is reported, not "repaired" into the wrong shape);
 *  - run while a setup is mid-flight (one pass at a time, per domain).
 */
@Injectable()
export class EmailDnsWatchService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(EmailDnsWatchService.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private prisma: PrismaService,
    private mailDns: MailDnsService,
    private eventService: EventService,
    private config: ConfigService,
  ) {}

  onModuleInit(): void {
    const intervalMs = Number(
      this.config.get('EMAIL_DNS_WATCH_INTERVAL_MS', String(15 * 60 * 1000)),
    );
    if (!Number.isFinite(intervalMs) || intervalMs <= 0) {
      this.logger.warn('EMAIL_DNS_WATCH disabled (invalid interval)');
      return;
    }
    this.timer = setInterval(() => {
      void this.pass().catch((err) => {
        this.logger.error(`Email DNS watch pass failed: ${(err as Error).message}`);
      });
    }, intervalMs);
    this.logger.log(`Email DNS watch started (every ${Math.round(intervalMs / 60000)} min)`);
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** One watch pass over every set-up email domain. */
  async pass(): Promise<{ repaired: string[]; unchanged: number; skipped: number }> {
    if (this.running) {
      return { repaired: [], unchanged: 0, skipped: -1 };
    }
    this.running = true;
    const repaired: string[] = [];
    let unchanged = 0;
    let skipped = 0;
    try {
      const domains = await this.prisma.emailDomain.findMany({
        where: { status: { in: ['VERIFIED', 'ACTIVE'] } },
        select: { id: true, projectId: true, domain: true },
      });
      for (const domain of domains) {
        try {
          const checks = await this.mailDns.verifyEmailDns(
            domain.projectId,
            domain.domain,
          );
          if (checks.unverifiable) {
            skipped += 1;
            continue;
          }
          const stale =
            !checks.dkim || !checks.mx || !checks.spf || !checks.dmarc;
          if (!stale) {
            unchanged += 1;
            continue;
          }
          await this.mailDns.setupEmailDns(domain.projectId, domain.domain);
          repaired.push(domain.domain);
          this.logger.warn(
            `Email DNS re-issued for ${domain.domain} (mx=${checks.mx} spf=${checks.spf} dkim=${checks.dkim} dmarc=${checks.dmarc}, MX was ${checks.mxActualHost ?? 'absent'})`,
          );
          await this.eventService.emit(
            'email.domain_auto_repaired',
            domain.projectId,
            { domain: domain.domain, checks },
            {},
          );
        } catch (err) {
          // A domain that cannot be reached is skipped, not failed —
          // the next pass tries again.
          skipped += 1;
          this.logger.debug(
            `Email DNS watch skipped ${domain.domain}: ${(err as Error).message}`,
          );
        }
      }
    } finally {
      this.running = false;
    }
    return { repaired, unchanged, skipped };
  }
}
