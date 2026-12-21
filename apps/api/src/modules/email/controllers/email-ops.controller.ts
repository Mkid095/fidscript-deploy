/**
 * Email operations centre — the read-only "platform health" surface.
 *
 * Everything returned here comes from persisted platform data, never mocked:
 *   - DKIM selector lifecycle     email.dkim_selectors        (DkimRotationService)
 *   - outbound-IP blocklist state email.ip_reputation_samples (EmailBlocklistSweepService)
 *   - delivery outcomes           email.email_delivery_attempts + email.messages
 *   - abuse/complaint events     email.abuse_events
 *   - sending restrictions        email.api_usage             (per-key daily usage vs limit)
 *   - mailbox activity           email.sync_cursors           (last JMAP poll per account)
 *
 * The DNS + SMTP platform health is the one live component: it runs the same
 * probe the 15-minute watch uses (verifyEmailDns, the health/email probe) so
 * the panel shows the current posture, and records what it saw. A DNS check
 * that cannot be run (no zone, no Stalwart keys) is reported as such, not as
 * "clean".
 *
 * This controller deliberately exposes no mutations — operations centre is a
 * monitor. Changes go through the existing reputation control endpoints
 * (emergency stop / pause / warmup) and the DNS repair pipelines.
 */
import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { ApiKeyOrJwtGuard } from '@/modules/auth/guards/api-key-or-jwt.guard';
import { ProjectMemberGuard } from '@/modules/auth/guards/project-member.guard';
import { PrismaService } from '@/prisma/prisma.service';
import { MailDnsService, EmailDnsVerification } from '@/modules/email/dns/mail-dns.service';
import { EmailHealthService } from '@/modules/email/services/email-health.service';

@ApiTags('email-ops')
@Controller('projects/:projectId/email/ops')
@UseGuards(ApiKeyOrJwtGuard, ProjectMemberGuard)
@ApiBearerAuth()
export class EmailOpsController {
  constructor(
    private prisma: PrismaService,
    private health: EmailHealthService,
    private mailDns: MailDnsService,
  ) {}

  /**
   * GET .../email/ops
   *
   * The single read the operations centre panel consumes: platform health,
   * DKIM selector state, outbound-IP blocklist verdicts, delivery + abuse
   * trends, sending-usage vs limits, mailbox activity and current DNS posture
   * — one round trip, all from persisted data.
   */
  @Get()
  @ApiOperation({ summary: 'Email operations centre snapshot (all data persisted)' })
  async snapshot(@Param('projectId') projectId: string, @Query('days') days?: string) {
    const window = days ? parseInt(days, 10) : 30;
    const since = new Date(Date.now() - window * 24 * 3600 * 1000);

    // The project's domains, with their live DNS posture checked the same way
    // the 15-minute watch checks it. A domain with no zone or no Stalwart
    // keys reports `unverifiable` rather than a false "clean".
    const domains = await this.prisma.emailDomain.findMany({
      where: { projectId },
      select: { id: true, domain: true, status: true, reputation: true },
    });
    const dnsPosture: Record<string, EmailDnsVerification | null> = {};
    for (const d of domains) {
      try {
        dnsPosture[d.domain] = await this.mailDns.verifyEmailDns(projectId, d.domain).catch(() => null);
      } catch {
        dnsPosture[d.domain] = null;
      }
    }

    // DKIM selector lifecycle — the rotation-reliability state.
    const dkimSelectors = await this.prisma.emailDkimSelector.findMany({
      where: { domainId: { in: domains.map((d) => d.id) } },
      orderBy: [{ state: 'asc' }, { name: 'asc' }],
    });

    // Outbound-IP blocklist verdicts — latest sample per (ip, blocklist).
    const ipSamples = await this.prisma.emailIpReputation.findMany({
      where: { checkedAt: { gte: new Date(Date.now() - 3 * 3600 * 1000) } },
      orderBy: { checkedAt: 'desc' },
      take: 200,
    });
    const ipVerdicts: Array<{
      ip: string;
      blocklist: string;
      listed: boolean;
      response: string | null;
      checkedAt: string;
    }> = [];
    const seen = new Set<string>();
    for (const s of ipSamples) {
      const key = `${s.ipAddress}:${s.blocklist}`;
      if (seen.has(key)) continue;
      seen.add(key);
      ipVerdicts.push({
        ip: s.ipAddress,
        blocklist: s.blocklist,
        listed: s.listed,
        response: s.response,
        checkedAt: s.checkedAt.toISOString(),
      });
    }

    // Delivery outcomes + abuse trend over the window. Statuses are stored
    // upper-case by the send worker (SENT / SOFT_BOUNCE / BOUNCED / DEAD), so
    // the filters must match that casing or every count reads zero.
    const [delivered, bounced, failed] = await Promise.all([
      this.prisma.emailDeliveryAttempt.count({
        where: { createdAt: { gte: since }, status: 'SENT' },
      }),
      this.prisma.emailDeliveryAttempt.count({
        where: { createdAt: { gte: since }, status: { in: ['BOUNCED', 'SOFT_BOUNCE'] } },
      }),
      this.prisma.emailDeliveryAttempt.count({
        where: { createdAt: { gte: since }, status: 'DEAD' },
      }),
    ]);
    const abuseEvents = await this.prisma.emailAbuseEvent.findMany({
      where: { projectId, createdAt: { gte: since } },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });

    // Sending usage vs limit, per API key.
    const usage = await this.prisma.emailApiUsage.findMany({
      where: { projectId, date: { gte: since } },
      select: {
        apiKeyId: true, sends: true, failures: true, bounces: true,
        dailyLimit: true, blockedUntil: true, lastFailureAt: true, date: true,
      },
      take: 100,
      orderBy: { date: 'desc' },
    });

    // Mailbox activity: the last JMAP poll per mailbox the project owns (the
    // sync cursor is keyed by Stalwart account, so join through the mailbox).
    const mailboxes = await this.prisma.emailMailbox.findMany({
      where: { domain: { projectId } },
      select: {
        id: true, localPart: true, isActive: true, stalwartAccountId: true,
        domain: { select: { domain: true } },
      },
      take: 200,
    });
    const mailboxActivity = await Promise.all(
      mailboxes
        .filter((m) => m.stalwartAccountId)
        .map((m) =>
          this.prisma.emailSyncCursor
            .findUnique({ where: { accountId: m.stalwartAccountId! } })
            .then((c) => ({
              mailbox: `${m.localPart}@${m.domain.domain}`,
              active: m.isActive,
              lastPolledAt: c?.lastPolledAt ?? null,
            })),
        ),
    );

    return {
      generatedAt: new Date().toISOString(),
      window: { days: window },
      domains,
      dnsPosture,
      dkimSelectors,
      ipVerdicts,
      delivery: { windowDays: window, delivered, bounced, failed },
      abuseEvents,
      usage,
      mailboxActivity,
      platform: await this.health.probe(),
    };
  }
}
