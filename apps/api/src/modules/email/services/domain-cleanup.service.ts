import { Injectable, NotFoundException, Logger } from '@nestjs/common';
import { PrismaService } from '@/prisma/prisma.service';
import { EventService } from '@/modules/events/event.service';
import { StalwartAccountService } from '@/modules/email/stalwart/stalwart-account.service';
import { DnsEngineService } from '@/modules/domains/dns/dns-engine.service';

/**
 * Domain cleanup: deletes all mailboxes in Stalwart before removing the domain.
 */
@Injectable()
export class DomainCleanupService {
  private readonly logger = new Logger(DomainCleanupService.name);

  constructor(
    private prisma: PrismaService,
    private eventService: EventService,
    private stalwartAccount: StalwartAccountService,
    private engine: DnsEngineService,
  ) {}

  async deleteDomain(projectId: string, domainId: string) {
    const domain = await this.prisma.emailDomain.findFirst({
      where: { id: domainId, projectId },
      include: { mailboxes: true },
    });
    if (!domain) throw new NotFoundException('Domain not found');

    for (const mailbox of domain.mailboxes) {
      if (mailbox.stalwartAccountId) {
        try {
          await this.stalwartAccount.deleteAccount(mailbox.stalwartAccountId);
        } catch (err) {
          this.logger.warn(`Failed to delete Stalwart account: ${err}`);
        }
      }
    }

    // Put the mail's DNS back the way it was — MX/SPF/DKIM/DMARC restored to
    // their captured originals (or removed) — while the website's records are
    // a different service and stay. Without this, deprovisioning email left
    // the platform's mail MX standing in the customer's zone forever.
    const ledgerDomain = await this.prisma.domain
      .findFirst({ where: { projectId, domain: domain.domain }, select: { id: true } })
      .catch(() => null);
    if (ledgerDomain) {
      await this.engine
        .release(ledgerDomain.id, projectId, domain.domain, ['email'])
        .catch((err) =>
          this.logger.warn(`[email-dns] release of ${domain.domain} failed: ${err instanceof Error ? err.message : err}`),
        );
    }

    await this.prisma.emailDomain.delete({ where: { id: domainId } });

    await this.eventService.emit('email.domain_deleted', projectId, {
      domainId,
      domain: domain.domain,
    }, {});

    return { deleted: true };
  }
}
