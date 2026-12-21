import { Injectable, Logger, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';
import { PrismaService } from '@/prisma/prisma.service';
import { EventService } from '@/modules/events/event.service';
import { DkimService } from '@/modules/email/dns/dkim.service';
import { MailDnsService } from '@/modules/email/dns/mail-dns.service';

/**
 * DkimRotationService — the rotation-reliability layer on top of Stalwart's
 * auto-rotating DKIM keys.
 *
 * Stalwart flips a new selector live the moment it creates the key pair; it
 * keeps the previous generation signing for a 7-day overlap, but the platform
 * only ever noticed a rotation on its next 15-minute DNS watch, published the
 * new TXT to the customer zone then, and never confirmed it reached public DNS
 * or cleaned up the old one. That left three gaps:
 *
 *   1. detection latency — a rotation is invisible until the watch passes;
 *   2. no proof the new TXT actually propagated publicly before it is needed;
 *   3. the retired selector's TXT is orphaned in the customer zone forever.
 *
 * This service closes them on its own (faster) cadence:
 *   - a selector newly seen in Stalwart is published immediately via
 *     MailDnsService.setupEmailDns (idempotent) and confirmed in public DNS
 *     over DoH, not just the provider zone;
 *   - a selector that drops out of the live set is marked retired and its TXT
 *     is RETAINED for a configurable window (the signing overlap), not deleted;
 *   - an obsolete selector's TXT is removed only once the domain still has a
 *     confirmed active successor, so a domain is never left with zero keys;
 *   - anything that cannot be confirmed publicly after a grace period, or a
 *     retirement that would leave no successor, emits `email.dkim_rotation_alert`.
 *
 * It never touches signing — Stalwart owns that — only the published DNS and
 * its lifecycle, which is what the platform is accountable for.
 */
@Injectable()
export class DkimRotationService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(DkimRotationService.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private prisma: PrismaService,
    private config: ConfigService,
    private events: EventService,
    private dkim: DkimService,
    private mailDns: MailDnsService,
  ) {}

  onModuleInit(): void {
    const intervalMs = Number(this.config.get('DKIM_ROTATION_INTERVAL_MS', String(5 * 60 * 1000)));
    if (!Number.isFinite(intervalMs) || intervalMs <= 0) return;
    this.timer = setInterval(() => {
      void this.pass().catch((err) =>
        this.logger.error(`DKIM rotation pass failed: ${(err as Error).message}`),
      );
    }, intervalMs);
    void this.pass().catch(() => undefined);
    this.logger.log(`DKIM rotation service started (every ${Math.round(intervalMs / 60000)} min)`);
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private retentionMs(): number {
    return Number(this.config.get('DKIM_RETENTION_DAYS', '7')) * 24 * 3600 * 1000;
  }

  private confirmGraceMs(): number {
    return Number(this.config.get('DKIM_CONFIRM_GRACE_HOURS', '6')) * 3600 * 1000;
  }

  async pass(): Promise<{ published: number; confirmed: number; retired: number; deleted: number; alerts: number }> {
    if (this.running) return { published: 0, confirmed: 0, retired: 0, deleted: 0, alerts: -1 };
    this.running = true;
    const out = { published: 0, confirmed: 0, retired: 0, deleted: 0, alerts: 0 };
    try {
      const domains = await this.prisma.emailDomain.findMany({
        where: { status: { in: ['VERIFIED', 'ACTIVE'] } },
        select: { id: true, projectId: true, domain: true },
      });
      for (const d of domains) {
        try {
          await this.processDomain(d, out);
        } catch (err) {
          this.logger.warn(`DKIM rotation pass: ${d.domain} — ${(err as Error).message}`);
        }
      }
    } finally {
      this.running = false;
    }
    return out;
  }

  private async processDomain(
    d: { id: string; projectId: string; domain: string },
    out: { published: number; confirmed: number; retired: number; deleted: number; alerts: number },
  ): Promise<void> {
    // The live selector set Stalwart currently signs with / wants published.
    // A null read (JMAP down) means "we do not know" — the live set may be
    // perfectly healthy, so NOTHING is retired on an unknown read; the pass
    // alerts and moves on. An empty-but-confirmed read (Stalwart knows the
    // domain and has no keys) is its own anomaly: the keys are missing, and
    // retiring the tracked selectors would strand the domain with zero TXT.
    const live = await this.dkim.listDkimRecords(d.domain).catch(() => null);
    if (live === null) {
      out.alerts += 1;
      await this.events.emit(
        'email.dkim_rotation_alert',
        d.projectId,
        { domain: d.domain, selector: null, reason: 'stalwart-unreachable' },
        {},
      );
      this.logger.warn(`DKIM rotation pass: ${d.domain} — Stalwart DKIM read failed, live set unknown`);
      return;
    }
    const liveNames = new Set(live.map((r) => r.name));

    // 1. Publish any selector we have not tracked as active yet — either a
    //    new generation or a previously-retired one Stalwart is offering
    //    again. Upsert (not create) so the unique (domain, name) pair can
    //    never collide with a retired row.
    const tracked = await this.prisma.emailDkimSelector.findMany({
      where: { domainId: d.id, state: 'active' },
    });
    const known = new Set(tracked.map((t) => t.name));
    const isNew = liveNames.size > 0 && [...liveNames].some((n) => !known.has(n));
    if (isNew) {
      // Force the publish now rather than waiting for the 15-min staleness watch.
      await this.mailDns.setupEmailDns(d.projectId, d.domain).catch(() => undefined);
      for (const name of liveNames) {
        if (!known.has(name)) {
          // A row in `retired` state coming back means Stalwart regenerated
          // the same selector: revive it (reset the confirmation) instead of
          // re-creating it.
          await this.prisma.emailDkimSelector.upsert({
            where: { domainId_name: { domainId: d.id, name } },
            create: { domainId: d.id, name, state: 'active', publishedAt: new Date() },
            update: {
              state: 'active',
              publishedAt: new Date(),
              publicConfirmedAt: null,
              retiredAt: null,
            },
          });
          out.published += 1;
        }
      }
      this.logger.log(`DKIM rotation: new selector(s) detected for ${d.domain} — republished`);
    }

    // 2. Confirm each live selector actually resolves in public DNS.
    const activeRows = await this.prisma.emailDkimSelector.findMany({ where: { domainId: d.id, state: 'active' } });
    let confirmedCount = 0;
    for (const row of activeRows) {
      if (!liveNames.has(row.name)) continue; // not live anymore, handled below
      if (row.publicConfirmedAt) {
        confirmedCount += 1;
        continue;
      }
      const pub = await this.publicTxt(row.name);
      if (pub.confirmed) {
        await this.prisma.emailDkimSelector.update({ where: { id: row.id }, data: { publicConfirmedAt: new Date() } });
        out.confirmed += 1;
        confirmedCount += 1;
      } else if (Date.now() - row.publishedAt.getTime() > this.confirmGraceMs()) {
        out.alerts += 1;
        await this.events.emit(
          'email.dkim_rotation_alert',
          d.projectId,
          { domain: d.domain, selector: row.name, reason: 'public-not-confirmed', publishedAt: row.publishedAt },
          {},
        );
        this.logger.warn(`DKIM rotation alert: ${row.name} not publicly resolvable for ${d.domain}`);
      }
    }

    // 3. Retire live-set selectors that dropped out — only when the live set
    //    is non-empty. An empty confirmed read means Stalwart has no keys,
    //    not that the keys rotated away: alert, and leave the TXT in place.
    if (liveNames.size === 0) {
      out.alerts += 1;
      await this.events.emit(
        'email.dkim_rotation_alert',
        d.projectId,
        { domain: d.domain, selector: null, reason: 'no-keys-reported' },
        {},
      );
      this.logger.warn(`DKIM rotation: ${d.domain} has no Stalwart DKIM keys — keeping the tracked selectors in place`);
      return;
    }
    for (const row of activeRows) {
      if (liveNames.has(row.name)) continue;
      await this.prisma.emailDkimSelector.update({
        where: { id: row.id },
        data: { state: 'retired', retiredAt: new Date() },
      });
      out.retired += 1;
      this.logger.log(`DKIM rotation: retired ${row.name} on ${d.domain} (retaining TXT for the signing overlap)`);
    }

    // 4. Retired selectors past the retention window: delete the orphan TXT,
    //    but ONLY if the domain still has a confirmed active successor.
    const successors = activeRows.filter((r) => liveNames.has(r.name) && r.publicConfirmedAt).length;
    const retiredRows = await this.prisma.emailDkimSelector.findMany({
      where: { domainId: d.id, state: 'retired' },
    });
    for (const row of retiredRows) {
      const ageMs = row.retiredAt ? Date.now() - row.retiredAt.getTime() : Number.MAX_SAFE_INTEGER;
      if (ageMs < this.retentionMs()) continue; // still inside the safe overlap
      if (successors === 0) {
        // No confirmed successor — refuse to delete; alert an operator.
        out.alerts += 1;
        await this.events.emit(
          'email.dkim_rotation_alert',
          d.projectId,
          { domain: d.domain, selector: row.name, reason: 'no-confirmed-successor', retiredAt: row.retiredAt },
          {},
        );
        this.logger.warn(`DKIM rotation: will not delete ${row.name} on ${d.domain} (no confirmed successor)`);
        continue;
      }
      await this.mailDns.removeDkimSelector(d.projectId, d.domain, row.name).catch(() => undefined);
      await this.prisma.emailDkimSelector.update({
        where: { id: row.id },
        data: { deletedAt: new Date() },
      });
      out.deleted += 1;
      this.logger.log(`DKIM rotation: retired TXT removed for ${row.name} on ${d.domain}`);
    }
  }

  /** Does `name` resolve a TXT answer in public DNS right now? */
  private async publicTxt(name: string): Promise<{ confirmed: boolean; definite: boolean }> {
    try {
      const resp = await axios.get(
        `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=TXT`,
        { headers: { Accept: 'application/dns-json' }, timeout: 8_000 },
      );
      const answers: Array<{ data?: string }> = resp.data?.Answer ?? [];
      return { confirmed: answers.length > 0 && answers.some((a) => String(a.data ?? '').includes('v=DKIM1')), definite: true };
    } catch (err: unknown) {
      // A definite NXDOMAIN (3xx) means "absent"; a network failure is not definitive.
      const status = (err as { response?: { status?: number } })?.response?.status;
      if (typeof status === 'number' && status >= 300 && status < 400) return { confirmed: false, definite: true };
      return { confirmed: false, definite: false };
    }
  }
}
