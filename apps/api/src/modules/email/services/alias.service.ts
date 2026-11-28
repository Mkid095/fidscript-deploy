import {
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '@/prisma/prisma.service';
import { EventService } from '@/modules/events/event.service';
import { CreateAliasDto } from '@/modules/email/dto/create-alias.dto';
import { UpdateAliasDto } from '@/modules/email/dto/update-alias.dto';
import {
  EMAIL_PROVIDER,
  IEmailProvider,
  ProviderAlias,
} from '@/modules/email/providers/i-email-provider';

type AliasTarget = {
  type: string;
  mailboxId?: string;
  address?: string;
  url?: string;
};

/**
 * Aliases — addresses that are accepted and routed, not just remembered.
 *
 * A platform-DB row alone means nothing to the mail server: with no
 * Stalwart account for the local part, every message bounces as an
 * unknown user. So each alias is first created in Stalwart as a Group
 * account (which is what makes the address exist), and only then written
 * down here. Internal targets point the Group at the destination
 * mailbox; external and webhook targets are routed by the platform when
 * the mail arrives (see EmailInboundService).
 */
@Injectable()
export class EmailAliasService {
  private readonly logger = new Logger(EmailAliasService.name);

  constructor(
    private prisma: PrismaService,
    private eventService: EventService,
    @Inject(EMAIL_PROVIDER) private provider: IEmailProvider,
  ) {}

  async createAlias(projectId: string, dto: CreateAliasDto) {
    const domain = await this.prisma.emailDomain.findFirst({
      where: { projectId, domain: dto.domain },
    });
    if (!domain) throw new NotFoundException('Domain not found');

    if (domain.status !== 'ACTIVE') {
      throw new BadRequestException('Domain must be ACTIVE before creating aliases');
    }

    const existing = await this.prisma.emailAlias.findFirst({
      where: { domainId: domain.id, localPart: dto.localPart },
    });
    if (existing) throw new BadRequestException('Alias already exists on this domain');

    for (const target of dto.targets) {
      this.assertValidTarget(target);
    }

    // The address must exist on the mail server first: without this, the
    // row below is a promise the server never keeps.
    const stalwartDomain = await this.provider.ensureDomain({ name: dto.domain });
    const accounts = await this.resolveInternalAccounts(dto.targets);
    const targetList = dto.targets as ProviderAlias['targets'];
    const stalwartAlias = await this.provider.createAlias({
      name: dto.localPart,
      domainId: stalwartDomain.id,
      targets: targetList,
      description: dto.description,
      accounts,
    });

    const alias = await this.prisma.emailAlias.create({
      data: {
        domainId: domain.id,
        localPart: dto.localPart,
        stalwartAccountId: stalwartAlias.id,
        targets: JSON.parse(JSON.stringify(dto.targets)),
        description: dto.description,
      },
    });

    await this.eventService.emit('email.alias_created', projectId, {
      aliasId: alias.id,
      email: `${dto.localPart}@${dto.domain}`,
      accounts,
    }, {});

    return alias;
  }

  async listAliases(projectId: string, domainId?: string) {
    const domains = domainId
      ? [await this.prisma.emailDomain.findFirst({ where: { id: domainId, projectId } })]
      : await this.prisma.emailDomain.findMany({ where: { projectId } });

    const domainIds = domains.filter(Boolean).map((d) => d!.id);
    return this.prisma.emailAlias.findMany({
      where: { domainId: { in: domainIds } },
      orderBy: { createdAt: 'desc' },
    });
  }

  async updateAlias(projectId: string, aliasId: string, dto: UpdateAliasDto) {
    const alias = await this.prisma.emailAlias.findFirst({
      where: { id: aliasId },
      include: { domain: { select: { projectId: true } } },
    });
    if (!alias || alias.domain.projectId !== projectId) {
      throw new NotFoundException('Alias not found');
    }

    const updateData: Record<string, unknown> = {};
    if (dto.targets !== undefined) {
      for (const target of dto.targets) this.assertValidTarget(target);
      updateData.targets = JSON.parse(JSON.stringify(dto.targets));

      // Keep the Stalwart Group's internal routing in step with the
      // platform's notion of where the mail goes.
      if (alias.stalwartAccountId) {
        const accounts = await this.resolveInternalAccounts(dto.targets);
        try {
          await this.provider.setAliasTargets(alias.stalwartAccountId, accounts);
        } catch (err) {
          this.logger.warn(
            `Could not re-point the alias group ${alias.localPart} in Stalwart: ${(err as Error).message}`,
          );
        }
      }
    }
    if (dto.isActive !== undefined) {
      updateData.isActive = dto.isActive;
      if (alias.stalwartAccountId) {
        try {
          await this.provider.setAliasEnabled(alias.stalwartAccountId, dto.isActive);
        } catch (err) {
          this.logger.warn(`Could not set alias ${alias.localPart} enabled in Stalwart: ${(err as Error).message}`);
        }
      }
    }
    if (dto.description !== undefined) updateData.description = dto.description;

    return this.prisma.emailAlias.update({ where: { id: aliasId }, data: updateData });
  }

  async deleteAlias(projectId: string, aliasId: string) {
    const alias = await this.prisma.emailAlias.findFirst({
      where: { id: aliasId },
      include: { domain: { select: { projectId: true } } },
    });
    if (!alias || alias.domain.projectId !== projectId) {
      throw new NotFoundException('Alias not found');
    }

    // Remove the server-side address so mail stops being accepted for it.
    // The DB row goes either way; a server that already lost the account
    // is not a reason to keep a dead alias around.
    if (alias.stalwartAccountId) {
      try {
        await this.provider.deleteAlias(alias.stalwartAccountId);
      } catch (err) {
        this.logger.warn(`Could not delete alias ${alias.localPart} from Stalwart: ${(err as Error).message}`);
      }
    }

    await this.prisma.emailAlias.delete({ where: { id: aliasId } });

    await this.eventService.emit('email.alias_deleted', projectId, { aliasId }, {});

    return { deleted: true };
  }

  private assertValidTarget(target: AliasTarget): void {
    if (target.type === 'mailbox' && !target.mailboxId) {
      throw new BadRequestException('mailbox target requires mailboxId');
    }
    if (target.type === 'external' && !target.address) {
      throw new BadRequestException('external target requires address');
    }
    if (target.type === 'webhook' && !target.url) {
      throw new BadRequestException('webhook target requires url');
    }
    if (!['mailbox', 'external', 'webhook'].includes(target.type)) {
      throw new BadRequestException(`Unknown target type: ${target.type}`);
    }
  }

  /**
   * The Stalwart account ids the alias's mailbox targets resolve to.
   * A target whose mailbox row has no server-side account yet is skipped
   * — the address is still accepted; it just delivers to nothing on the
   * server until that mailbox is created.
   */
  private async resolveInternalAccounts(
    targets: AliasTarget[],
  ): Promise<string[]> {
    const mailboxIds = targets
      .filter((t) => t.type === 'mailbox' && t.mailboxId)
      .map((t) => t.mailboxId!);
    if (mailboxIds.length === 0) return [];
    const mailboxes = await this.prisma.emailMailbox.findMany({
      where: { id: { in: mailboxIds } },
      select: { id: true, stalwartAccountId: true },
    });
    return mailboxes
      .filter((m) => m.stalwartAccountId)
      .map((m) => m.stalwartAccountId as string);
  }
}
