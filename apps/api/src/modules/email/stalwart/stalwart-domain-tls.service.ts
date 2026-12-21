/**
 * StalwartDomainTlsService — per-domain automatic TLS on the mail server.
 *
 * Third-party mail clients (Outlook, Thunderbird, Apple Mail…) refuse the
 * bootstrap self-signed certificate Stalwart ships, so every email domain
 * needs a publicly trusted certificate served on mail.<domain> /
 * imap.<domain> / smtp.<domain>. Stalwart can do this end to end:
 *
 *   - an x:AcmeProvider (Let's Encrypt, dns-01) signs the certificates;
 *   - an x:DnsServer (Cloudflare) publishes the _acme-challenge records;
 *   - the domain's dnsManagement/certificateManagement set to Automatic
 *     makes Stalwart issue and renew the cert, writing it into the TLS
 *     material the mail listeners serve.
 *
 * The two provider objects are platform-level: found by their shape,
 * created only when absent. The per-domain update is idempotent (writing
 * the same management config again is a no-op), so it runs on every
 * email-domain setup and heals itself after a Stalwart data-store wipe.
 */
import * as fs from 'fs';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { StalwartJmapService } from './stalwart-core.service';

@Injectable()
export class StalwartDomainTlsService {
  private readonly logger = new Logger(StalwartDomainTlsService.name);

  constructor(
    private readonly jmap: StalwartJmapService,
    private readonly config: ConfigService,
  ) {}

  /** The platform's own domain the ACME account's renewal/notice mail goes to. */
  private get adminDomain(): string {
    return this.config.get<string>('PLATFORM_DOMAIN', 'fidscript.com');
  }

  /**
   * The platform-level provider pair: the Let's Encrypt ACME account
   * (dns-01) and the Cloudflare DNS writer it publishes challenges
   * through. Both are found by shape, created only when absent.
   */
  private async ensureProviders(): Promise<{ acme: string; dns: string }> {
    // Find the ACME provider: the Let's Encrypt directory on a DNS-01
    // challenge. One is enough — the account is shared by every domain.
    const acmeList = await this.jmap.jmapCall([
      ['x:AcmeProvider/get', { ids: null, properties: ['challengeType', 'directory'] }, 'a'],
    ]);
    const acmeRows = (
      acmeList.methodResponses.find((r) => r[0] === 'x:AcmeProvider/get')?.[1] as {
        list?: Array<{ id: string; challengeType?: string; directory?: string }>;
      }
    )?.list ?? [];
    let acme = acmeRows.find(
      (p) =>
        p.directory?.includes('letsencrypt.org') && p.challengeType === 'Dns01',
    )?.id;
    if (!acme) {
      const res = await this.jmap.jmapCall([
        [
          'x:AcmeProvider/set',
          {
            create: {
              'letsencrypt': {
                challengeType: 'Dns01',
                // Stalwart registers the ACME account itself on creation;
                // the contact map is a key-set (value true), not a list.
                // The notice address is on the platform's OWN domain, not a
                // hardcoded one — a foreign install gets its own.
                contact: { [`mailto:admin@${this.adminDomain}`]: true },
                directory: 'https://acme-v02.api.letsencrypt.org/directory',
                renewBefore: 'R23',
              },
            },
            ids: [],
          },
          'a',
        ],
      ]);
      const created = (res.methodResponses[0]?.[1] as { created?: Record<string, { id: string }> })
        .created?.['letsencrypt'];
      if (!created?.id) {
        throw new Error(
          `Could not create the ACME provider: ${JSON.stringify(
            res.methodResponses[0]?.[1] ?? {},
          ).slice(0, 400)}`,
        );
      }
      acme = created.id;
      this.logger.log('Minted the platform ACME provider (Let\'s Encrypt, dns-01)');
    }

    // The Cloudflare DNS writer: found by @type, created with the
    // platform's own token when absent.
    const dnsList = await this.jmap.jmapCall([['x:DnsServer/get', { ids: null }, 'd']]);
    const dnsRows = (
      dnsList.methodResponses.find((r) => r[0] === 'x:DnsServer/get')?.[1] as {
        list?: Array<{ id: string; '@type'?: string }>;
      }
    )?.list ?? [];
    let dns = dnsRows.find((s) => s['@type'] === 'Cloudflare')?.id;
    if (!dns) {
      const res = await this.jmap.jmapCall([
        [
          'x:DnsServer/set',
          {
            create: {
              'fidscript-cf': {
                '@type': 'Cloudflare',
                // The same token the platform's DNS engine reads from
                // CLOUDFLARE_API_TOKEN_FILE.
                secret: { '@type': 'Value', secret: this.cloudflareToken() },
                description: 'Fidscript platform — Cloudflare DNS',
              },
            },
            ids: [],
          },
          'd',
        ],
      ]);
      const created = (res.methodResponses[0]?.[1] as { created?: Record<string, { id: string }> })
        .created?.['fidscript-cf'];
      if (!created?.id) {
        throw new Error(
          `Could not create the Cloudflare DNS server: ${JSON.stringify(
            res.methodResponses[0]?.[1] ?? {},
          ).slice(0, 400)}`,
        );
      }
      dns = created.id;
      this.logger.log('Minted the platform Cloudflare DNS server object');
    }

    return { acme, dns };
  }

  /**
   * The Cloudflare API token the platform's DNS engine uses. Absent or
   * empty is a hard failure: without it the ACME provider cannot publish
   * its challenge records.
   */
  private cloudflareToken(): string {
    const file = process.env.CLOUDFLARE_API_TOKEN_FILE;
    if (!file) throw new Error('CLOUDFLARE_API_TOKEN_FILE is not set — no Cloudflare token');
    const token = fs.readFileSync(file, 'utf8').trim();
    if (!token) throw new Error(`${file} is empty`);
    return token;
  }

  /**
   * One domain: automatic DNS (the record families Stalwart itself
   * generates — SRV + auto-config discovery) and automatic certificates
   * for the mail's hostnames. The platform's own DNS engine keeps owning
   * the MX/A/SPF/DKIM records; Stalwart's dnsManagement must not sweep
   * them away, so those families stay out of publishRecords.
   */
  async configureDomain(domain: string): Promise<void> {
    const { acme, dns } = await this.ensureProviders();

    const res = await this.jmap.jmapCall([
      ['x:Domain/get', { ids: null, properties: ['id', 'name'] }, 'g'],
    ]);
    const rows = (
      res.methodResponses.find((r) => r[0] === 'x:Domain/get')?.[1] as {
        list?: Array<{ id: string; name: string }>;
      }
    )?.list ?? [];
    const row = rows.find((d) => d.name === domain);
    if (!row) {
      this.logger.warn(`Domain ${domain} is not in Stalwart yet — TLS skipped`);
      return;
    }

    const setRes = await this.jmap.jmapCall([
      [
        'x:Domain/set',
        {
          update: {
            [row.id]: {
              dnsManagement: {
                '@type': 'Automatic',
                dnsServerId: dns,
                origin: domain,
                publishRecords: { srv: true, autoConfig: true, autoConfigLegacy: true },
              },
              certificateManagement: {
                '@type': 'Automatic',
                acmeProviderId: acme,
                // Stalwart adds the apex + mta-sts/autodiscover names on
                // its own; these are the client-facing mail hostnames.
                subjectAlternativeNames: {
                  [`mail.${domain}`]: true,
                  [`imap.${domain}`]: true,
                  [`smtp.${domain}`]: true,
                },
              },
            },
          },
          ids: [],
        },
        'u',
      ],
    ]);
    const notUpdated = (
      setRes.methodResponses.find((r) => r[0] === 'x:Domain/set')?.[1] as {
        notUpdated?: Record<string, unknown>;
      }
    )?.notUpdated;
    if (notUpdated && Object.keys(notUpdated).length > 0) {
      throw new Error(
        `Stalwart rejected the TLS configuration for ${domain}: ${JSON.stringify(notUpdated).slice(0, 400)}`,
      );
    }
    this.logger.log(`Domain ${domain}: automatic certificates + service DNS enabled`);
  }

  /**
   * The failure-tolerant face: the caller writes the mail domain's own
   * DNS records either way; a TLS failure degrades to the bootstrap
   * certificate and is retried on the next setup run.
   */
  async configureDomainBestEffort(domain: string): Promise<{ ok: boolean; error?: string }> {
    try {
      await this.configureDomain(domain);
      return { ok: true };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`TLS configuration for ${domain} skipped: ${message}`);
      return { ok: false, error: message };
    }
  }
}
