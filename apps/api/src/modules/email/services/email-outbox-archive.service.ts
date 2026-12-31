/**
 * Outbox archiving — save a platform-sent message into the owning
 * mailbox's "Sent Items" folder.
 *
 * The platform sends mail through the SMTP submission path (the worker),
 * which delivers but never files a copy where the sender will see it.
 * Webmail keeps its own "Sent" JMAP mailbox, so a message the platform
 * sent on a project's behalf was invisible under "Sent". This service
 * closes that gap: after a send is accepted, it files an outbound copy
 * into the sender mailbox's Stalwart "Sent Items" mailbox, mirroring what
 * a manual webmail send produces.
 *
 * Best-effort by contract. A failure here (Stalwart down, no Stalwart
 * account for the sender, etc.) must never fail or delay the send that
 * already went out — the caller swallows the error and the message simply
 * won't have a "Sent" copy. The send itself is already complete by the
 * time this runs.
 */
import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '@/prisma/prisma.service';
import { IEmailProvider, EMAIL_PROVIDER } from '@/modules/email/providers/i-email-provider';
import { Inject } from '@nestjs/common';

export interface OutboxArchiveInput {
  projectId: string;
  /** The message's visible From address (e.g. `support@soostori.co.ke`). */
  from: string;
  /** Recipient address(es). */
  to?: string[];
  subject?: string;
  text?: string;
  html?: string;
  /** ISO timestamp to stamp the Sent copy with. Defaults to now. */
  sentAt?: string;
}

@Injectable()
export class EmailOutboxArchiveService {
  private readonly logger = new Logger(EmailOutboxArchiveService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(EMAIL_PROVIDER) private readonly emailProvider: IEmailProvider,
  ) {}

  /**
   * File the outbound copy into the sender mailbox's Sent folder.
   *
   * @returns the JMAP message id of the filed copy, or `null` when there is
   *   no mailbox to file it into (the sender isn't a managed mailbox) or the
   *   Stalwart write could not be made. Never throws.
   */
  async archive(input: OutboxArchiveInput): Promise<string | null> {
    let accountId: string | null;
    try {
      accountId = await this.resolveStalwartAccount(input.projectId, input.from);
    } catch (err) {
      this.logger.warn(
        `Outbox archive: could not resolve sender ${input.from} → ${(err as Error).message}`,
      );
      return null;
    }

    if (!accountId) {
      // The From is not a mailbox the platform manages (a DKIM-only sender
      // identity, an external address, or a project without the mailbox
      // provisioned yet). Nothing to file into — that is fine, not an error.
      this.logger.debug(`Outbox archive: no Stalwart account for ${input.from}; skipping`);
      return null;
    }

    try {
      const jmapMessageId = await this.emailProvider.saveOutboundMessage({
        accountId,
        from: input.from,
        to: input.to,
        subject: input.subject,
        text: input.text,
        html: input.html,
        sentAt: input.sentAt,
      });
      this.logger.log(
        `Outbox archive: filed ${input.from} → ${accountId} Sent as ${jmapMessageId}`,
      );
      return jmapMessageId;
    } catch (err) {
      // Best-effort: the send already happened; a filing failure just means no
      // "Sent" copy. Never let this surface up the delivery path.
      this.logger.warn(
        `Outbox archive: failed to file Sent copy for ${input.from} → ${accountId}: ${(err as Error).message}`,
      );
      return null;
    }
  }

  /**
   * The Stalwart account id that owns the `from` address, or null when the
   * address is not one of the project's managed mailboxes.
   */
  private async resolveStalwartAccount(
    projectId: string,
    from: string,
  ): Promise<string | null> {
    const [localPart, domainName] = this.splitAddress(from);
    if (!localPart || !domainName) return null;

    const mailbox = await this.prisma.emailMailbox.findFirst({
      where: {
        localPart,
        domain: { projectId, domain: domainName },
      },
      select: { stalwartAccountId: true },
    });
    return mailbox?.stalwartAccountId ?? null;
  }

  /** `Name <a@b>` → `a@b`; bare `a@b` passes through. */
  private splitAddress(from: string): [string | null, string | null] {
    const raw = (from ?? '').trim();
    if (!raw) return [null, null];
    const match = raw.match(/<([^>]+)>/);
    const address = (match ? match[1] : raw).trim();
    const at = address.lastIndexOf('@');
    if (at <= 0) return [null, null];
    return [address.slice(0, at), address.slice(at + 1)];
  }
}
