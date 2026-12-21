import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  EMAIL_PROVIDER,
  IEmailProvider,
  ProviderDkimRecord,
} from '@/modules/email/providers/i-email-provider';

/**
 * DKIM key management — Stalwart side only.
 *
 * Stalwart auto-generates and rotates its DKIM keys per domain
 * (`dkimManagement: Automatic`), and on the v0.16 build the key store is
 * reachable through the JMAP admin protocol only — the legacy REST
 * `/api/dkim` endpoints that this service used no longer exist and 404.
 * The keys are therefore read through the provider's
 * `listDomainDkimRecords`, which follows whatever selectors Stalwart
 * currently has. The private keys never leave Stalwart; only the TXT
 * values get published, and that happens in `MailDnsService` because it
 * owns the per-project Cloudflare connection.
 */
@Injectable()
export class DkimService {
  private readonly logger = new Logger(DkimService.name);

  constructor(@Inject(EMAIL_PROVIDER) private provider: IEmailProvider) {}

  /**
   * The DKIM TXT records the domain should carry in DNS right now.
   *
   * The list moves with key rotation (selectors like
   * `v1-ed25519-20261106`), so callers publish every record they get and
   * re-run this on each pass rather than caching. Empty means the domain
   * has no keys yet in Stalwart.
   *
   * Before listing, the domain itself is ensured in Stalwart: Stalwart only
   * auto-generates DKIM keys for domains it knows, and the email-DNS setup
   * can run before anything has registered the mail domain on the server.
   * Without that, this returns [] forever and every DKIM check stays
   * "pending" no matter how many times the setup is re-run.
   */
  async listDkimRecords(domain: string): Promise<ProviderDkimRecord[]> {
    let records = await this.provider.listDomainDkimRecords(domain);
    if (records.length === 0) {
      records = await this.ensureDkimKeys(domain);
    }
    this.logger.log(
      `DKIM records for ${domain}: ${
        records.map((r) => r.name).join(', ') || '(none yet)'
      }`,
    );
    return records;
  }

  /**
   * Register the domain on Stalwart and wait for its auto-DKIM keys.
   * Keys are generated on first sight of a domain, so give Stalwart a few
   * seconds and poll before reporting "no keys".
   */
  private async ensureDkimKeys(domain: string): Promise<ProviderDkimRecord[]> {
    await this.provider.ensureDomain({ name: domain, isEnabled: true });
    for (let i = 0; i < 10; i++) {
      const records = await this.provider.listDomainDkimRecords(domain);
      if (records.length > 0) return records;
      if (i < 9) await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    this.logger.warn(`Stalwart knows ${domain} but has generated no DKIM keys yet.`);
    return [];
  }
}
