import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '@/prisma/prisma.service';
import { DnsProvider } from '@/modules/domains/providers/dns-provider.interface';
import { DomainDnsService } from '@/modules/domains/services/domain-dns.service';
import { decryptSecret } from '@/modules/infrastructure/secrets/secret-encryption';

/**
 * The ONE place a project's own DNS provider comes from.
 *
 * Every write and every check funnels through here, so the zone a record is
 * written to and the zone it is read back from are, by construction, the
 * same one. It resolves the project's own Cloudflare connection — from the
 * new `Secret` store first, then the legacy `DomainConnection` — and targets
 * the customer's zone through a per-project provider.
 *
 * It **fails closed**: with no connection it returns `null` ("no DNS account
 * is connected"), and it never substitutes the platform's own provider. That
 * is the whole reason the resolver exists — writing a customer's records into
 * the platform's zone is the failure this class prevents.
 */
@Injectable()
export class ProviderResolverService {
  private readonly logger = new Logger(ProviderResolverService.name);

  constructor(
    private prisma: PrismaService,
    private domainDns: DomainDnsService,
  ) {}

  /** The project's own provider, or `null` when it has no DNS connection. */
  async resolve(projectId: string): Promise<DnsProvider | null> {
    // 1. The new source of truth: the project's Cloudflare token + zone,
    //    kept encrypted in the Secret store and decrypted in-process.
    const token = await this.prisma.secret
      .findUnique({
        where: { projectId_key: { projectId, key: 'CLOUDFLARE_OAUTH_TOKEN' } },
      })
      .then((row) => (row ? decryptSecret(row.encryptedValue) : null))
      .catch(() => null);
    if (token) {
      const zoneId = await this.prisma.secret
        .findUnique({
          where: { projectId_key: { projectId, key: 'CLOUDFLARE_ZONE_ID' } },
        })
        .then((row) => (row ? decryptSecret(row.encryptedValue) : null))
        .catch(() => null);
      const { ProjectCloudflareProvider } = await import(
        '@/modules/infrastructure/primitives/project-cloudflare-provider'
      );
      return new ProjectCloudflareProvider(token, zoneId ?? undefined);
    }

    // 2. Legacy source: the customer's DomainConnection (decrypted here,
    //    still targeting the customer's zone, never the platform's).
    return this.domainDns.getProjectProvider(projectId);
  }

  /** Like `resolve`, but refuses with a clear reason instead of returning null. */
  async resolveOrThrow(projectId: string, label = 'the DNS account'): Promise<DnsProvider> {
    const provider = await this.resolve(projectId);
    if (!provider) {
      this.logger.warn(`[dns-resolver] No DNS provider for project ${projectId}`);
      throw new Error(`No ${label} is connected for this project — connect one to write DNS.`);
    }
    return provider;
  }
}
