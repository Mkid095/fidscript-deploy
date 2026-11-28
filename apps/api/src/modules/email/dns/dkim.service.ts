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
   */
  async listDkimRecords(domain: string): Promise<ProviderDkimRecord[]> {
    const records = await this.provider.listDomainDkimRecords(domain);
    this.logger.log(
      `DKIM records for ${domain}: ${
        records.map((r) => r.name).join(', ') || '(none yet)'
      }`,
    );
    return records;
  }
}
