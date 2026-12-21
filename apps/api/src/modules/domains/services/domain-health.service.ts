import {
  Injectable,
  Logger,
  NotFoundException,
  ConflictException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '@/prisma/prisma.service';
import { EventService } from '@/modules/events/event.service';
import { DkimService } from '@/modules/email/dns/dkim.service';
import { MailDnsService } from '@/modules/email/dns/mail-dns.service';
import { DomainChecksService } from './domain-checks.service';
import { DomainAccessService } from './domain-access.service';
import { DomainDnsService } from './domain-dns.service';
import { reservedHostReason } from './reserved-hosts';
import { PlatformHostnamesService } from './platform-hostnames.service';

@Injectable()
export class DomainHealthService {
  private readonly logger = new Logger(DomainHealthService.name);

  constructor(
    private prisma: PrismaService,
    private config: ConfigService,
    private eventService: EventService,
    private checks: DomainChecksService,
    private access: DomainAccessService,
    private dns: DomainDnsService,
    private dkimService: DkimService,
    private hostnames: PlatformHostnamesService,
    private mailDns: MailDnsService,
  ) {}

  async checkHealth(domainId: string) {
    const domain = await this.prisma.domain.findUnique({
      where: { id: domainId },
      include: { deployment: { select: { deploymentUrl: true } } },
    });
    if (!domain) return;
    if (
      !['TLS_PENDING', 'ACTIVE', 'BROKEN'].includes(domain.dnsStatus as string)
    )
      return;

    const start = Date.now();
    let dnsOk = false;
    let routingOk = false;
    let sslOk = false;
    let emailOk = false;
    let sslExpiresInDays: number | null = null;
    let errorMessage = '';

    try {
      const [dns, routing, ssl, sslExp, email] = await Promise.all([
        this.checks.checkDnsPropagation(domain),
        this.checks.checkHttpRouting(domain),
        this.checks.checkSsl(domain),
        this.checks.getSslExpiresInDays(domain),
        this.checks.checkEmailRecords(domain),
      ]);
      dnsOk = dns;
      routingOk = routing;
      sslOk = ssl;
      sslExpiresInDays = sslExp;
      emailOk = email;
    } catch (err) {
      errorMessage = err instanceof Error ? err.message : String(err);
    }

    const responseTimeMs = Date.now() - start;

    // Health score: DNS 30 + SSL 30 + Email 20 + Routing 20 = 100
    const checks = { dnsOk, routingOk, sslOk, emailOk };
    const weights = { dnsOk: 30, routingOk: 20, sslOk: 30, emailOk: 20 };
    const healthScore = Object.entries(checks).reduce(
      (score, [key, ok]) =>
        score + (ok ? weights[key as keyof typeof weights] : 0),
      0,
    );

    let healthStatus: 'ok' | 'degraded' | 'broken' = 'ok';
    if (!dnsOk || !routingOk) healthStatus = 'broken';
    else if (!sslOk) healthStatus = 'degraded';

    await this.prisma.domainHealthCheck.create({
      data: {
        domainId,
        dnsOk,
        routingOk,
        sslOk,
        emailOk,
        responseTimeMs,
        sslExpiresInDays,
        status: healthStatus,
        errorMessage: errorMessage || null,
      },
    });

    await this.prisma.domain.update({
      where: { id: domainId },
      data: {
        sslLastCheckedAt: new Date(),
        sslExpiresAt:
          sslExpiresInDays != null
            ? new Date(Date.now() + sslExpiresInDays * 86_400_000)
            : undefined,
        sslLastError: sslOk ? null : errorMessage || 'SSL check failed',
      },
    });

    const currentStatus = domain.dnsStatus as string;

    if (sslOk && currentStatus === 'TLS_PENDING') {
      await this.prisma.domain.update({
        where: { id: domainId },
        data: {
          dnsStatus: 'ACTIVE',
          sslStatus: 'ACTIVE',
          sslIssuedAt: new Date(),
        },
      });
      await this.emit(domainId, domain.projectId, '', 'domains.verified', {
        domain: domain.domain,
        score: healthScore,
      });
      this.logger.log(
        `[domains] Domain ${domain.domain} reached ACTIVE (SSL confirmed)`,
      );
      return;
    }

    if (!routingOk && currentStatus === 'ACTIVE') {
      await this.prisma.domain.update({
        where: { id: domainId },
        data: { dnsStatus: 'BROKEN' },
      });
      await this.emit(
        domainId,
        domain.projectId,
        '',
        'domains.health_changed',
        { domain: domain.domain, status: 'broken', score: healthScore },
      );
      this.logger.warn(
        `[domains] Domain ${domain.domain} went BROKEN: ${errorMessage}`,
      );
      return;
    }

    if (routingOk && sslOk && currentStatus === 'BROKEN') {
      await this.prisma.domain.update({
        where: { id: domainId },
        data: { dnsStatus: 'ACTIVE' },
      });
      await this.emit(domainId, domain.projectId, '', 'domains.recovered', {
        domain: domain.domain,
        score: healthScore,
      });
      this.logger.log(`[domains] Domain ${domain.domain} recovered to ACTIVE`);
    } else {
      // Emit health_changed for any status change
      await this.emit(
        domainId,
        domain.projectId,
        '',
        'domains.health_changed',
        { domain: domain.domain, status: healthStatus, score: healthScore },
      );
    }
  }

  private async emit(
    domainId: string,
    projectId: string,
    userId: string,
    type: string,
    payload: Record<string, unknown>,
  ) {
    await this.eventService.emit(
      type as any,
      projectId,
      { domainId, ...payload },
      {
        actorId: userId || undefined,
        actorType: 'user',
        resourceType: 'domain',
        resourceId: domainId,
      },
    );
  }

  async getLatestHealth(userId: string, projectId: string, domainId: string) {
    await this.access.ensureAccess(userId, projectId);
    const latest = await this.prisma.domainHealthCheck.findFirst({
      where: { domainId },
      orderBy: { checkedAt: 'desc' },
    });
    if (!latest) return null;

    // Compute weighted health score: DNS 30 + SSL 30 + Email 20 + Routing 20
    const score = [
      latest.dnsOk ? 30 : 0,
      latest.routingOk ? 20 : 0,
      latest.sslOk ? 30 : 0,
      latest.emailOk ? 20 : 0,
    ].reduce((a, b) => a + b, 0);

    return {
      dnsOk: latest.dnsOk,
      routingOk: latest.routingOk,
      sslOk: latest.sslOk,
      emailOk: latest.emailOk,
      responseTimeMs: latest.responseTimeMs,
      sslExpiresInDays: latest.sslExpiresInDays,
      status: latest.status as 'ok' | 'degraded' | 'broken',
      errorMessage: latest.errorMessage,
      checkedAt: latest.checkedAt.toISOString(),
      score,
      breakdown: {
        dns: latest.dnsOk ? 30 : 0,
        routing: latest.routingOk ? 20 : 0,
        ssl: latest.sslOk ? 30 : 0,
        email: latest.emailOk ? 20 : 0,
      },
    };
  }

  async triggerHealthCheck(
    userId: string,
    projectId: string,
    domainId: string,
  ) {
    await this.access.ensureAccess(userId, projectId);
    const domain = await this.prisma.domain.findFirst({
      where: { id: domainId, projectId },
    });
    if (!domain) throw new NotFoundException('Domain not found');
    // Fire-and-forget async check
    setTimeout(() => {
      this.checkHealth(domainId).catch((err) => {
        this.logger.error(
          `Health check failed for domain ${domainId}: ${err.message}`,
        );
      });
    }, 0);
    return { status: 'checking', message: 'Health check triggered' };
  }

  async getDnsRecords(userId: string, projectId: string, domainId: string) {
    await this.access.ensureAccess(userId, projectId);
    const domain = await this.prisma.domain.findFirst({
      where: { id: domainId, projectId },
      include: {
        deployment: { select: { deploymentUrl: true } },
        dnsConnection: true,
      },
    });
    if (!domain) throw new NotFoundException('Domain not found');

    // The email records the WRITER publishes — the same builder and
    // context as the write path, so the panel's "should hold" column and
    // the zone's "does hold" column can agree. A hardcoded copy of these
    // values in this panel is how a healthy record came to read
    // "missing" (soostori.co.ke, 2026-12-14: the writer had moved on to
    // the `ip4:` SPF and the platform rua while the panel still wanted
    // the old strings).
    const desiredEmail = await this.mailDns
      .desiredEmailRecords(projectId, domain.domain)
      .catch(() => null);
    const desiredSpf =
      desiredEmail?.records.find(
        (r) => r.type === 'TXT' && r.name === domain.domain && r.content.startsWith('v=spf1'),
      )?.content;
    const desiredDmarc =
      desiredEmail?.records.find((r) => r.name === `_dmarc.${domain.domain}`)?.content;

    const records: Array<{
      type: string;
      name: string;
      value: string;
      priority?: number;
      ttl?: number;
      status: 'ok' | 'missing' | 'pending' | 'proxied';
      category: 'deployment' | 'email' | 'verification';
      /** The record is orange-clouded in Cloudflare and fronts the platform's own edge. */
      proxied?: boolean;
      notes?: string;
    }> = [];
    const isApex = domain.apexDomain;

    // Deployment records
    if (isApex) {
      // The server's own address — a literal "YOUR_SERVER_IP" is a record
      // that points nowhere.
      records.push({
        type: 'A',
        name: '@',
        value: this.config.get<string>('SERVER_IP', ''),
        ttl: 300,
        status: 'pending',
        category: 'deployment',
      });
    } else {
      // The CNAME points at the PROJECT's host (D14) — the domain's first
      // label says nothing about which project it belongs to.
      const project = await this.prisma.project.findUnique({
        where: { id: projectId },
        select: { slug: true },
      });
      const slug =
        project?.slug ??
        this.extractSlug(domain.deployment?.deploymentUrl ?? domain.domain);
      // The platform's own domain — not a literal. A record that points at
      // "apps.local" is a record that points nowhere.
      records.push({
        type: 'CNAME',
        name: domain.domain.split('.')[0],
        value: this.hostnames.defaultHost(slug),
        ttl: 300,
        status: 'pending',
        category: 'deployment',
      });
    }
    records.push({
      type: 'TXT',
      name: `_fidscript-verification.${domain.domain}`,
      value: `FIDScript verified ${domainId}`,
      ttl: 300,
      status: 'pending',
      category: 'verification',
    });

    // Email records — the values the email module actually writes
    // (MailDnsService.setupEmailDns). The health check and the writer must
    // agree, or a "broken" record is one the repair will keep rewriting.
    records.push({
      type: 'A',
      name: `mail.${domain.domain}`,
      value: this.config.get<string>('SERVER_IP', ''),
      ttl: 300,
      status: 'pending',
      category: 'email',
    });
    records.push({
      type: 'MX',
      name: '@',
      value: `mail.${domain.domain}`,
      priority: 10,
      ttl: 300,
      status: 'pending',
      category: 'email',
    });

    // SPF record
    records.push({
      type: 'TXT',
      name: '@',
      value: desiredSpf ?? 'v=spf1 mx ~all',
      ttl: 300,
      status: 'pending',
      category: 'email',
    });

    // DKIM records — the ones Stalwart currently signs with (it rotates
    // them), not a hardcoded selector.
    let liveDkim: Array<{ name: string; value: string }> = [];
    try {
      liveDkim = await this.dkimService.listDkimRecords(domain.domain);
    } catch {
      /* Stalwart unreachable — the row below says so honestly */
    }
    if (liveDkim.length > 0) {
      for (const record of liveDkim) {
        records.push({
          type: 'TXT',
          name: record.name,
          value: record.value,
          ttl: 300,
          status: 'pending',
          category: 'email',
        });
      }
    } else {
      records.push({
        type: 'TXT',
        name: `?._domainkey.${domain.domain}`,
        value: 'v=DKIM1; (from the mail server; unavailable now)',
        ttl: 300,
        status: 'pending',
        category: 'email',
      });
    }

    // DMARC record
    records.push({
      type: 'TXT',
      name: '_dmarc',
      value:
        desiredDmarc ??
        `v=DMARC1; p=quarantine; rua=mailto:dmarc@${domain.domain}; pct=100`,
      ttl: 300,
      status: 'pending',
      category: 'email',
    });

    // ── The status each record actually holds, right now ──────────────────
    // The record list above is what the domain SHOULD hold. This is what it
    // DOES hold. A connected account's zone is the authority — it is read
    // straight from the provider, so a record the platform just wrote shows
    // as live without waiting for the public resolvers to catch up. Without
    // a connection the platform can only ask the open internet (DoH), and
    // a network failure says "can't tell", not "missing".
    await this.resolveRecordStatuses(domain, projectId, records);

    return { domainId, domain: domain.domain, records };
  }

  /**
   * Fill in the real status of each wished record: `ok` where the value is
   * live, `missing` where it is not, `pending` only where it cannot be told.
   * Mutates `records` in place and sets a short `notes` line explaining
   * anything that is not simply `ok`.
   */
  private async resolveRecordStatuses(
    domain: { domain: string; apexDomain: boolean; dnsMode: string },
    projectId: string,
    records: Array<{
      type: string;
      name: string;
      value: string;
      category: 'deployment' | 'email' | 'verification';
      status: 'ok' | 'missing' | 'pending' | 'proxied';
      proxied?: boolean;
      notes?: string;
    }>,
  ): Promise<void> {
    // The provider's zone, when the account is connected — authoritative.
    let live: Map<string, Set<string>> | null = null;
    // Which (type:name) pairs are orange-clouded in the connected zone —
    // the platform's edge must be reached directly, so a proxied record that
    // fronts the platform's IP is a fault, not an "ok".
    let proxied: Map<string, boolean> | null = null;
    const provider = await this.dns
      .getProjectProvider(projectId)
      .catch(() => null);
    if (provider) {
      try {
        const zoneId = await provider.getZoneId(domain.domain);
        if (zoneId) {
          const zoneRecords = await provider.listRecords({ zoneId });
          live = new Map();
          proxied = new Map();
          for (const record of zoneRecords) {
            const key = `${record.type}:${record.name}`;
            const values = live.get(key) ?? new Set<string>();
            values.add(record.content);
            live.set(key, values);
            proxied.set(key, (proxied.get(key) ?? false) || Boolean(record.proxied));
          }
        }
      } catch {
        live = null;
        proxied = null;
      }
    }

    // The full name a record lives at. Deployment records (the apex A or the
    // non-apex CNAME) always sit at the domain itself; the rest are relative
    // to the zone, where a bare label is a subdomain and a dotted name is
    // already full.
    const wantedFor = (record: (typeof records)[number]): string => {
      if (record.category === 'deployment') return domain.domain;
      if (record.name === '@') return domain.domain;
      if (!record.name.includes('.')) return `${record.name}.${domain.domain}`;
      return record.name;
    };

    for (const record of records) {
      const wanted = wantedFor(record);
      if (live) {
        // The provider's zone: presence is a fact, not a guess.
        const values = live.get(`${record.type}:${wanted}`);
        const isProxied = proxied?.get(`${record.type}:${wanted}`) ?? false;
        if (values && values.has(record.value)) {
          if (isProxied) {
            // The value is right but the record is orange-clouded, so
            // Cloudflare's edge (a Cloudflare IP) fronts it and the
            // platform's certificate is never presented. Unproxy it.
            record.status = 'proxied';
            record.proxied = true;
            record.notes =
              'This record is orange-clouded (proxied) in Cloudflare, so its traffic never ' +
              'reaches the platform. Switch it off — DNS only — and the connection works.';
          } else {
            record.status = 'ok';
          }
        } else {
          record.status = 'missing';
          record.notes = 'Not in the connected account’s zone yet.';
        }
        continue;
      }

      // No connected account: ask the open internet.
      const { values, definite } = await this.checks.dohLookup(
        wanted,
        record.type,
      );
      if (values.includes(record.value)) {
        record.status = 'ok';
      } else if (definite) {
        record.status = 'missing';
        record.notes =
          'Not visible to public DNS yet — it may still be propagating, or not set.';
      } else {
        record.status = 'pending';
        record.notes =
          'Could not be checked right now — no DNS account is connected and the lookup failed.';
      }
    }
  }

  async autoConfigureDnsRecords(
    userId: string,
    projectId: string,
    domainId: string,
  ) {
    await this.access.ensureAccess(userId, projectId);
    const domain = await this.prisma.domain.findFirst({
      where: { id: domainId, projectId },
      include: {
        deployment: { select: { deploymentUrl: true } },
        dnsConnection: true,
      },
    });
    if (!domain) throw new NotFoundException('Domain not found');
    if (domain.dnsMode !== 'cloudflare_auto') {
      throw new ConflictException('Domain is not in Cloudflare auto mode');
    }

    // A name the platform answers on is not a project's to write records for.
    const reason = reservedHostReason(
      domain.domain,
      this.config.get<string>('PLATFORM_DOMAIN', 'apps.local'),
    );
    if (reason) throw new ConflictException(reason);

    // The project's own account — the one the person connected with.
    const provider = await this.dns.getProjectProvider(projectId);
    if (!provider) {
      throw new ConflictException(
        'This project has no DNS account connected — connect one and the records can be written for you.',
      );
    }

    return this.dns.cloudflareAutoSetup(
      domainId,
      domain.domain,
      await this.dns.targetHost(projectId),
      domain.apexDomain,
      provider,
    );
  }

  /** The domain this platform answers on. */
  private platformDomain(): string {
    return this.config.get<string>('PLATFORM_DOMAIN', 'apps.local');
  }

  private extractSlug(deploymentUrl: string): string {
    try {
      const host = deploymentUrl
        .replace('https://', '')
        .replace('http://', '')
        .split(':')[0];
      return host.split('.')[0];
    } catch {
      return 'app';
    }
  }
}
