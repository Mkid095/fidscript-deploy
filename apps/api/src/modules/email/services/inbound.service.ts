import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '@/prisma/prisma.service';
import { EventService } from '@/modules/events/event.service';
import { WebhookService } from '@/modules/email/services/webhook.service';
import { BounceHandlerService } from '@/modules/email/services/bounce-handler.service';
import { EmailCatchallDeliveryService } from '@/modules/email/services/email-catchall-delivery.service';
import { SmtpSendService } from '@/modules/email/smtp/smtp-send.service';

type AliasTarget = {
  type: string;
  mailboxId?: string;
  address?: string;
  url?: string;
};

/**
 * Inbound email ingestion: receives mail from Stalwart webhook,
 * creates metadata rows, fires webhooks, dispatches alias and catch-all
 * rules.
 *
 * Bounce/complaint handling is delegated to BounceHandlerService.
 * Catch-all delivery is delegated to EmailCatchallDeliveryService.
 * Catch-all CRUD lives in EmailCatchallCrudService.
 *
 * Alias targets are all routed here:
 *   - mailbox  → the row is re-attributed to the destination mailbox
 *   - external → the message is re-sent through the platform's outbound
 *                path (SmtpSendService) to the external address
 *   - webhook  → POSTed via WebhookService
 */
@Injectable()
export class EmailInboundService {
  private readonly logger = new Logger(EmailInboundService.name);

  constructor(
    private prisma: PrismaService,
    private eventService: EventService,
    private webhookService: WebhookService,
    private bounceHandler: BounceHandlerService,
    private catchallDelivery: EmailCatchallDeliveryService,
    private smtpSend: SmtpSendService,
  ) {}

  async handleInboundEmail(payload: {
    from: string; to: string; subject: string; sizeBytes: number; spamScore?: number;
  }) {
    const [localPart, domainName] = payload.to.split('@');
    if (!domainName) return { success: false, reason: 'Invalid to address' };

    const domain = await this.prisma.emailDomain.findFirst({ where: { domain: domainName } });
    if (!domain) return { success: false, reason: 'Domain not found' };

    const mailbox = await this.prisma.emailMailbox.findFirst({
      where: { domainId: domain.id, localPart, isActive: true },
    });

    const alias = await this.prisma.emailAlias.findFirst({
      where: { domainId: domain.id, localPart, isActive: true },
    });

    const emailMessage = await this.prisma.emailMessage.create({
      data: {
        mailboxId: mailbox?.id,
        projectId: domain.projectId,
        from: payload.from, to: payload.to, subject: payload.subject,
        sizeBytes: BigInt(payload.sizeBytes),
        spamScore: payload.spamScore ?? null, status: 'RECEIVED',
      },
    });

    await this.eventService.emit('email.received', domain.projectId, {
      messageId: emailMessage.id,
      // jmapMessageId may be populated by the Stalwart Sieve notify payload;
      // inbound attachment extraction guards on its presence.
      jmapMessageId: undefined as string | undefined,
      mailboxId: mailbox?.id,
      // Mailbox localPart is needed by the listener to resolve JMAP credentials.
      mailboxLocal: mailbox?.localPart ?? localPart,
      from: payload.from, to: payload.to, subject: payload.subject,
    }, {});

    if (alias) await this.deliverAliasTargets(alias, emailMessage.id, domain.projectId, mailbox?.id, payload);

    if (!mailbox && !alias) {
      await this.deliverCatchAllIfAny(domain.id, emailMessage.id, domain.projectId, payload);
    }

    return { success: true, messageId: emailMessage.id };
  }

  /**
   * Route an alias's incoming message to every target it declares.
   * Each target type is independent, so a failing external re-send never
   * blocks the webhook POSTs and vice versa.
   */
  private async deliverAliasTargets(
    alias: { id: string; targets: unknown },
    emailMessageId: string,
    projectId: string,
    mailboxId: string | undefined,
    payload: { from: string; to: string; subject: string },
  ): Promise<void> {
    const targets = (alias.targets as AliasTarget[]).filter((t) => t && t.type);
    for (const target of targets) {
      try {
        await this.routeAliasTarget(target, emailMessageId, projectId, mailboxId, payload);
      } catch (err) {
        // One bad target must not silently drop the rest of the routing.
        this.logger.warn(
          `Alias target (${target.type}) failed for ${payload.to}: ${(err as Error).message}`,
        );
      }
    }
  }

  private async routeAliasTarget(
    target: AliasTarget,
    emailMessageId: string,
    projectId: string,
    currentMailboxId: string | undefined,
    payload: { from: string; to: string; subject: string },
  ): Promise<void> {
    if (target.type === 'webhook' && target.url) {
      const result = await this.webhookService.deliver(target.url!, {
        event: 'received', messageId: emailMessageId, projectId,
        mailboxId: currentMailboxId, to: payload.to, from: payload.from, subject: payload.subject,
        timestamp: new Date().toISOString(),
      });
      if (result.delivered) {
        await this.eventService.emit('email.webhook_triggered', projectId, {
          messageId: emailMessageId, url: target.url, attempts: result.attempts,
        }, {});
      }
      return;
    }

    if (target.type === 'mailbox' && target.mailboxId) {
      // The server may already have delivered the message to this mailbox
      // (the alias Group's `accounts`); the platform row just points at the
      // place the owner will look for it.
      if (target.mailboxId !== currentMailboxId) {
        await this.prisma.emailMessage.update({
          where: { id: emailMessageId },
          data: { mailboxId: target.mailboxId, status: 'RECEIVED' },
        });
      }
      await this.eventService.emit('email.alias_forwarded', projectId, {
        messageId: emailMessageId, kind: 'mailbox', mailboxId: target.mailboxId,
      }, {});
      return;
    }

    if (target.type === 'external' && target.address) {
      // Re-send through the platform's outbound path. The webhook payload
      // carries no body, so the re-send uses whatever the message row has
      // (extracted body or a forwarding note) — a forward, not a copy.
      const row = await this.prisma.emailMessage.findUnique({
        where: { id: emailMessageId },
        select: { subject: true, textBody: true, htmlBody: true },
      });
      await this.smtpSend.send(
        projectId,
        {
          from: payload.to,
          to: target.address,
          subject: row?.subject?.startsWith('Fwd:') ? row.subject : `Fwd: ${row?.subject ?? payload.subject}`,
          text: row?.textBody || `[Forwarded from ${payload.to}] ${payload.subject}`,
          html: row?.htmlBody ?? undefined,
        }, undefined, { enforceActive: false },
      );
      await this.eventService.emit('email.alias_forwarded', projectId, {
        messageId: emailMessageId, kind: 'external', address: target.address,
      }, {});
      return;
    }
  }

  private async deliverCatchAllIfAny(
    domainId: string,
    emailMessageId: string,
    projectId: string,
    payload: { from: string; to: string; subject: string },
  ): Promise<void> {
    const catchAll = await this.prisma.catchAllRule.findUnique({ where: { domainId } });
    if (!catchAll) return;
    const raw = catchAll.target as unknown as {
      type?: string; mailboxId?: string; address?: string; url?: string;
    } | null;
    if (!raw?.type) return;
    const target = { type: raw.type, mailboxId: raw.mailboxId, address: raw.address, url: raw.url };
    if (!this.catchallDelivery.isActive(target)) return;
    await this.catchallDelivery.deliver(target, {
      messageId: emailMessageId, projectId,
      from: payload.from, to: payload.to, subject: payload.subject,
    });
  }

  handleBounce(payload: { messageId: string; to: string; error: string; code?: string }) {
    return this.bounceHandler.handleBounce(payload);
  }

  handleComplaint(payload: { email: string; userAgent?: string }) {
    return this.bounceHandler.handleComplaint(payload);
  }
}
