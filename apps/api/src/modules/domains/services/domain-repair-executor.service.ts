import { Injectable, Logger, Inject } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '@/prisma/prisma.service';
import { EventService } from '@/modules/events/event.service';
import { DnsProvider } from '@/modules/domains/providers/dns-provider.interface';
import { DomainSslService } from './domain-ssl.service';
import { MailDnsService } from '@/modules/email/dns/mail-dns.service';
import {
  DomainRepairPlannerService,
  RepairType,
} from './domain-repair-planner.service';

export type RepairStatus =
  | 'planned'
  | 'approved'
  | 'running'
  | 'completed'
  | 'failed'
  | 'requires_approval';

export interface RepairResult {
  repairRunId: string;
  status: RepairStatus;
  actionsPerformed: RepairType[];
  success: boolean;
  error: string | null;
}

/**
 * DomainRepairExecutorService
 *
 * Executes repair plans produced by DomainRepairPlannerService.
 *
 * Repair levels:
 * - Level 1: Creates incident, waits for user approval, executes on approval
 * - Level 2: Auto-executes based on domain policy
 *
 * Repair types supported:
 * - SSL: ssl_renewal, ssl_reissue
 * - DNS: dns_txt_recreated, dns_cname_recreated, dns_a_recreated, dns_aaaa_recreated
 * - Email: mx_recreated, spf_recreated, dmarc_recreated, dkim_recreated
 */
@Injectable()
export class DomainRepairExecutorService {
  private readonly logger = new Logger(DomainRepairExecutorService.name);

  constructor(
    private prisma: PrismaService,
    private eventService: EventService,
    private ssl: DomainSslService,
    private mailDns: MailDnsService,
    private config: ConfigService,
    @Inject('DNS_PROVIDER') private dnsProvider: DnsProvider,
  ) {}

  // ── Public entry point ──────────────────────────────────────────────────────

  /**
   * Execute a repair plan for a domain.
   * Called by the repair queue worker after approval (or auto-approved by policy).
   */
  async executeRepair(
    domainId: string,
    plan: { actions: Array<{ type: RepairType }> },
    incidentId?: string | null,
  ): Promise<RepairResult> {
    const domain = await this.prisma.domain.findUnique({
      where: { id: domainId },
      include: {
        dnsConnection: true,
        deployment: { select: { deploymentUrl: true } },
        // The CNAME's target is the project's host (D14) — the slug comes
        // with the domain.
        project: { select: { slug: true } },
      },
    });
    if (!domain) throw new Error(`Domain ${domainId} not found`);

    // Create repair run record
    const repairRun = await this.prisma.domainRepairRun.create({
      data: {
        domainId,
        incidentId: incidentId ?? null,
        repairType: plan.actions.map((a) => a.type).join(','),
        status: 'running',
        beforeState: {},
      },
    });

    await this.emit(domainId, domain.projectId, 'domains.repair.started', {
      repairRunId: repairRun.id,
      domain: domain.domain,
      actions: plan.actions.map((a) => a.type),
    });

    const actionsPerformed: RepairType[] = [];
    let success = true;
    let error: string | null = null;

    for (const action of plan.actions) {
      try {
        await this.executeAction(domain, action.type);
        actionsPerformed.push(action.type);
      } catch (err) {
        success = false;
        error = err instanceof Error ? err.message : String(err);
        this.logger.error(
          `[repair-executor] action ${action.type} failed: ${error}`,
        );
        break;
      }
    }

    const status: RepairStatus = success ? 'completed' : 'failed';
    await this.prisma.domainRepairRun.update({
      where: { id: repairRun.id },
      data: {
        status,
        afterState: { actionsPerformed, success },
        error,
        completedAt: new Date(),
      },
    });

    if (success) {
      await this.emit(domainId, domain.projectId, 'domains.repair.completed', {
        repairRunId: repairRun.id,
        domain: domain.domain,
        actions: actionsPerformed,
      });
      // Resolve incident if one was linked
      if (incidentId) {
        await this.prisma.domainIncident.update({
          where: { id: incidentId },
          data: { status: 'resolved', resolvedAt: new Date() },
        });
        await this.emit(
          domainId,
          domain.projectId,
          'domains.incident.resolved',
          {
            domain: domain.domain,
            incidentId,
            repairedBy: repairRun.id,
          },
        );
      }
    } else {
      await this.emit(domainId, domain.projectId, 'domains.repair.failed', {
        repairRunId: repairRun.id,
        domain: domain.domain,
        actions: actionsPerformed,
        error,
      });
    }

    return {
      repairRunId: repairRun.id,
      status,
      actionsPerformed,
      success,
      error,
    };
  }

  // ── Action dispatch ─────────────────────────────────────────────────────────

  private async executeAction(
    domain: {
      id: string;
      domain: string;
      projectId: string;
      dnsMode: string;
      dnsConnection: { provider: string } | null;
      deployment: { deploymentUrl: string | null } | null;
    },
    actionType: RepairType,
  ): Promise<void> {
    const systemUser = 'system';
    switch (actionType) {
      case 'ssl_renewal':
        await this.ssl.renewSsl(systemUser, domain.projectId, domain.id);
        break;

      case 'ssl_reissue':
        await this.ssl.reissueSsl(systemUser, domain.projectId, domain.id);
        break;

      case 'dns_txt_recreated':
      case 'dns_cname_recreated':
      case 'dns_a_recreated':
      case 'dns_aaaa_recreated':
        await this.repairDnsRecord(domain, actionType);
        break;

      case 'mx_recreated':
      case 'spf_recreated':
      case 'dmarc_recreated':
      case 'dkim_recreated':
        // All four email records are repaired as one pass, from the email
        // module's source of truth (the live Stalwart DKIM set + the mail
        // host the MX should point at). Repairing them individually with
        // each module's own copy of the "expected" values is how the two
        // subsystems used to disagree about what DNS should hold.
        await this.repairEmailRecords(domain);
        break;

      case 'routing_reconfigured':
        await this.repairRouting(domain);
        break;

      default:
        throw new Error(`Unknown repair action: ${actionType}`);
    }
  }

  // ── Routing repairs ─────────────────────────────────────────────────────────

  /**
   * Put a customer hostname back in front of a version that is actually
   * running.
   *
   * This is the repair for the orphan-router incident (soostori.co.ke,
   * 2026-12-14): the domain row pointed at a deployment that never reached
   * SUCCESS, so the routes renderer — which publishes a custom domain's
   * router only for domains linked to the newest success — had nothing to
   * render, and the edge answered the customer's name with its default 404
   * while the internal host kept working.
   *
   * The repair mirrors the ownership doctrine the runner follows on a
   * non-success settle: the name follows the newest surviving SUCCESS
   * (or is unlinked when there is none), and the routers are republished.
   * The republish is the deployments module's job — it owns the routes
   * file — so this side only moves the pointer and raises the seam event.
   */
  private async repairRouting(
    domain: {
      id: string;
      domain: string;
      projectId: string;
      deploymentId?: string | null;
    },
  ): Promise<void> {
    let linkIsLive = false;
    if (domain.deploymentId) {
      const linked = await this.prisma.deployment.findUnique({
        where: { id: domain.deploymentId },
        select: { status: true },
      });
      linkIsLive = linked?.status === 'SUCCESS';
    }

    if (!linkIsLive) {
      const survivor = await this.prisma.deployment.findFirst({
        where: {
          projectId: domain.projectId,
          status: 'SUCCESS',
          ...(domain.deploymentId ? { id: { not: domain.deploymentId } } : {}),
        },
        orderBy: { createdAt: 'desc' },
        select: { id: true },
      });
      await this.prisma.domain.update({
        where: { id: domain.id },
        data: { deploymentId: survivor?.id ?? null },
      });
      this.logger.log(
        `[repair] ${domain.domain} re-linked to ${
          survivor ? survivor.id.slice(0, 8) : 'no surviving version (unlinked)'
        }`,
      );
    }

    // The republish runs even when the link was already live: a correctly
    // linked domain can still have lost its router (a sync that ran while
    // the link was broken, a wiped file, a crash mid-write). The event is
    // the seam — the deployments module re-syncs its routes file on it.
    await this.emit(domain.id, domain.projectId, 'domain.routing-repaired', {
      domain: domain.domain,
    });
  }

  // ── DNS repairs ─────────────────────────────────────────────────────────────

  private async repairDnsRecord(
    domain: {
      id: string;
      domain: string;
      dnsMode: string;
      dnsConnection: { provider: string } | null;
      deployment: { deploymentUrl: string | null } | null;
    },
    actionType: RepairType,
  ) {
    if (domain.dnsMode !== 'cloudflare_auto' || !domain.dnsConnection) {
      throw new Error(
        'Auto-DNS not configured for this domain — cannot auto-repair',
      );
    }

    const zoneId = await this.dnsProvider.getZoneId(domain.domain);
    if (!zoneId) throw new Error(`No zone found for ${domain.domain}`);

    const recordType = actionType
      .replace('dns_', '')
      .replace('_recreated', '')
      .toUpperCase();
    const recordName =
      actionType === 'dns_txt_recreated'
        ? `_fidscript-verification.${domain.domain}`
        : domain.domain;
    const recordContent = this.getRecordContent(
      domain,
      recordType as 'A' | 'AAAA' | 'CNAME' | 'TXT',
    );

    // Check if record already exists
    const existing = await this.dnsProvider.listRecords({
      zoneId,
      name: domain.domain,
      type: recordType as any,
    });
    if (existing.length > 0) {
      this.logger.log(
        `[repair] ${recordType} record already exists for ${domain.domain}, skipping recreation`,
      );
      return;
    }

    await this.dnsProvider.createRecord({
      zoneId,
      type: recordType as any,
      name: recordName,
      content: recordContent,
      ttl: 300,
      proxied: recordType === 'A' || recordType === 'AAAA',
    });

    this.logger.log(
      `[repair] Created ${recordType} record for ${domain.domain}`,
    );
  }

  private getRecordContent(
    domain: {
      domain: string;
      deployment: { deploymentUrl: string | null } | null;
      project?: { slug: string } | null;
    },
    type: 'A' | 'AAAA' | 'CNAME' | 'TXT',
  ): string {
    switch (type) {
      case 'A':
        // The server's own address. A record that points at a placeholder
        // is a record that points nowhere.
        return this.config.get<string>('SERVER_IP', '');
      case 'AAAA':
        return this.config.get<string>('SERVER_IPV6', '');
      case 'CNAME':
        // The project's host is the target (D14) — the deployment's own host
        // when there is one, the project's slug-published host otherwise.
        // The domain's first label says nothing about the project.
        return (
          domain.deployment?.deploymentUrl ??
          `${domain.project?.slug ?? domain.domain.split('.')[0]}.${this.config.get<string>('PLATFORM_DOMAIN', 'apps.local')}`
        );
      case 'TXT':
        return `FIDScript verified ${domain.domain}`;
    }
  }

  /**
   * The email records, repaired as one pass through the email module.
   *
   * That module writes the values the mail system actually runs on:
   * the A record for the mail host, the MX set normalised to it, the
   * matching SPF, the DMARC report address, and the DKIM TXT records
   * Stalwart currently signs with (it auto-rotates; a repair must
   * follow whatever it wants, never a stale or platform-invented key).
   */
  private async repairEmailRecords(domain: {
    id: string;
    domain: string;
    projectId: string;
  }) {
    const result = await this.mailDns.setupEmailDns(domain.projectId, domain.domain);
    const failed = [result.dkim, result.mx, result.aRecord, result.spf, result.dmarc]
      .filter((r) => !r.ok)
      .map((r) => r.error ?? 'unknown');
    if (failed.length > 0) {
      throw new Error(
        `Email records not fully written for ${domain.domain}: ${failed.join('; ')}`,
      );
    }
    this.logger.log(`[repair] email records repaired for ${domain.domain}`);
  }

  // ── Event helper ──────────────────────────────────────────────────────────

  private async emit(
    domainId: string,
    projectId: string,
    type: string,
    payload: Record<string, unknown>,
  ) {
    this.eventService.emit(
      type as any,
      projectId,
      { domainId, ...payload },
      {
        actorType: 'system',
        resourceType: 'domain',
        resourceId: domainId,
      },
    );
  }
}
