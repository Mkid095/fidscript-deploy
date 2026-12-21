import { Injectable, Logger, BadRequestException } from '@nestjs/common';
import { PrismaService } from '@/prisma/prisma.service';
import { ConfigService } from '@nestjs/config';
import { MailDnsService } from '@/modules/email/dns/mail-dns.service';
import { DkimService } from '@/modules/email/dns/dkim.service';
import { ProviderResolverService } from '@/modules/domains/dns/provider-resolver.service';

/**
 * DomainEmailRecordsService
 *
 * Auto-configures email DNS records (MX, SPF, DKIM, DMARC) for a domain.
 *
 * The records themselves are the email module's — `MailDnsService` is the
 * single source of truth (it is also what the one-click setup and the
 * background repair write). This service keeps the wizard's flow shape
 * (verify first, then configure, then report) and the domain's
 * capability flag, but it no longer carries a second opinion on what
 * the records should say. In particular the DKIM keys come from
 * Stalwart's own auto-managed set, not from a key pair the platform
 * generated and the mail server never uses.
 */
@Injectable()
export class DomainEmailRecordsService {
  private readonly logger = new Logger(DomainEmailRecordsService.name);
  private readonly platformDomain: string;

  constructor(
    private prisma: PrismaService,
    private configService: ConfigService,
    private mailDns: MailDnsService,
    private dkimService: DkimService,
    private resolver: ProviderResolverService,
  ) {
    this.platformDomain = this.configService.get<string>('PLATFORM_DOMAIN', 'apps.local');
  }

  /**
   * Auto-configure all email DNS records for a domain.
   *
   * @param domainId The domain to configure
   * @returns Summary of what was written
   */
  async autoConfigureEmailRecords(domainId: string): Promise<{
    mx: number;
    spf: boolean;
    dkim: boolean;
    dmarc: boolean;
    records: Array<{ type: string; name: string; content: string }>;
  }> {
    const domain = await this.prisma.domain.findUnique({
      where: { id: domainId },
      include: { dnsConnection: true },
    });
    if (!domain) throw new BadRequestException('Domain not found');

    // Domain must be verified before we can configure email
    if (domain.dnsStatus !== 'ACTIVE' && domain.dnsStatus !== 'TLS_PENDING') {
      throw new BadRequestException(
        `Domain must be verified before email DNS setup. Current status: ${domain.dnsStatus}`,
      );
    }

    // One pass writes the whole set: A record for the mail host, the
    // normalised MX set, SPF, DMARC and every live Stalwart DKIM record.
    // The domain's own row is the ledger owner, so the records are tracked
    // (with an original snapshot) and a later deprovision can restore them.
    const result = await this.mailDns.setupEmailDns(domain.projectId, domain.domain, {
      domainId: domain.id,
      confirmed: true,
    });

    const records: Array<{ type: string; name: string; content: string }> = [];
    if (result.aRecord.ok) {
      records.push({ type: 'A', name: result.aRecordHost, content: result.aRecordIp ?? '' });
    }
    if (result.mx.ok) {
      records.push({ type: 'MX', name: '@', content: result.mxHost });
    }
    if (result.spf.ok) {
      records.push({ type: 'TXT', name: '@', content: result.spfRecord });
    }
    if (result.dmarc.ok) {
      records.push({ type: 'TXT', name: `_dmarc.${domain.domain}`, content: result.dmarcRecord });
    }
    for (const dkim of result.dkimRecords) {
      if (result.dkim.ok) records.push({ type: 'TXT', name: dkim.name, content: dkim.value });
    }

    // Mark the domain as email-configured (the capability flag the rest of
    // the wizard and the project views key off).
    await this.prisma.domain
      .update({
        where: { id: domainId },
        data: {
          emailProvider: this.platformDomain,
          capabilities: {
            ...(domain.capabilities as object),
            email: true,
            inboundEmail: true,
          },
        } as never,
      })
      .catch(() => {
        /* the column may not exist on an older schema — the records are what matter */
      });

    this.logger.log(`[email-dns] Email DNS configuration complete for ${domain.domain}`);

    return {
      mx: result.mx.ok ? 1 : 0,
      spf: result.spf.ok,
      dkim: result.dkim.ok,
      dmarc: result.dmarc.ok,
      records,
    };
  }

  /**
   * Check which email records exist for a domain.
   * Used by the wizard to show status of each record.
   */
  async checkEmailRecords(domainId: string): Promise<{
    mx: boolean;
    spf: boolean;
    dkim: boolean;
    dmarc: boolean;
    details: Array<{ type: string; name: string; status: 'ok' | 'missing' }>;
  }> {
    const domain = await this.prisma.domain.findUnique({ where: { id: domainId } });
    if (!domain) throw new BadRequestException('Domain not found');

    // Read through the project's own provider — the same one the writer uses —
    // so "is it set up?" is answered about the zone the records were written to.
    const dns = await this.resolver.resolve(domain.projectId);
    if (!dns) {
      return { mx: false, spf: false, dkim: false, dmarc: false, details: [] };
    }
    const zoneId = await dns.getZoneId(domain.domain);
    if (!zoneId) {
      return { mx: false, spf: false, dkim: false, dmarc: false, details: [] };
    }

    const details: Array<{ type: string; name: string; status: 'ok' | 'missing' }> = [];

    // Check MX
    const mxRecords = await dns.listRecords({ zoneId, name: domain.domain, type: 'MX' }).catch(() => []);
    const mxOk = mxRecords.length > 0;
    details.push({ type: 'MX', name: '@', status: mxOk ? 'ok' : 'missing' });

    // Check SPF
    const spfRecords = await dns.listRecords({ zoneId, name: domain.domain, type: 'TXT' }).catch(() => []);
    const spfOk = spfRecords.some((r) => r.content.startsWith('v=spf1'));
    details.push({ type: 'TXT', name: '@ (SPF)', status: spfOk ? 'ok' : 'missing' });

    // Check DKIM against the keys Stalwart actually wants published.
    let dkimOk = false;
    let liveDkim: Array<{ name: string; value: string }> = [];
    try {
      liveDkim = await this.dkimService.listDkimRecords(domain.domain);
    } catch {
      /* Stalwart unreachable — cannot judge */
    }
    if (liveDkim.length > 0) {
      const zoneTxt = await dns.listRecords({ zoneId, type: 'TXT' }).catch(() => []);
      dkimOk = liveDkim.every(
        (want) => zoneTxt.some((r) => r.name === want.name && r.content === want.value),
      );
      for (const want of liveDkim) {
        details.push({
          type: 'TXT',
          name: want.name,
          status: zoneTxt.some((r) => r.name === want.name && r.content === want.value)
            ? 'ok'
            : 'missing',
        });
      }
    } else {
      details.push({ type: 'TXT', name: 'DKIM', status: 'missing' });
    }

    // Check DMARC
    const dmarcRecords = await dns.listRecords({ zoneId, name: `_dmarc.${domain.domain}`, type: 'TXT' }).catch(() => []);
    const dmarcOk = dmarcRecords.some((r) => r.content.startsWith('v=DMARC1'));
    details.push({ type: 'TXT', name: '_dmarc', status: dmarcOk ? 'ok' : 'missing' });

    return { mx: mxOk, spf: spfOk, dkim: dkimOk, dmarc: dmarcOk, details };
  }
}
