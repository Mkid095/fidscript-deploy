import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '@/prisma/prisma.service';
import { SmtpSendService } from '@/modules/email/smtp/smtp-send.service';
import { SmtpSendOpts } from '@/modules/email/smtp/smtp-send-precheck.service';
import { ListMessagesDto } from '@/modules/email/dto/list-messages.dto';
import { MarkMessagesReadDto } from '@/modules/email/dto/mark-messages-read.dto';
import { DeleteMessagesDto } from '@/modules/email/dto/delete-messages.dto';
import { SendEmailDto } from '@/modules/email/dto/send-email.dto';
import { ImportEmailMessagesDto } from '@/modules/email/dto/import-email-messages.dto';
import type { EmailStatus } from '@prisma/client';

/**
 * The export/import document, as it goes over the wire: the same shape both
 * ways, so a file the platform wrote imports back cleanly.
 */
export interface EmailMessageTransferDoc {
  version: number;
  exportedAt?: string;
  projectId?: string;
  messages: Array<{
    from: string;
    to: string;
    subject?: string;
    text?: string;
    html?: string;
    direction: 'in' | 'out';
    receivedAt?: string;
    sentAt?: string;
  }>;
}

/**
 * The direction a message has, read off its own record. There is no
 * direction column: an inbound row is RECEIVED (or still PROCESSING its way
 * to receipt), everything else in the outbound lifecycle is "out".
 */
function messageDirection(status: string): 'in' | 'out' {
  return status === 'RECEIVED' ? 'in' : 'out';
}

/**
 * Message metadata operations: list, get, mark read/starred, delete.
 * SMTP sending is handled by SmtpSendService.
 */
@Injectable()
export class EmailMessageService {
  constructor(
    private prisma: PrismaService,
    private smtpSend: SmtpSendService,
  ) {}

  sendEmail(projectId: string, dto: SendEmailDto, opts?: SmtpSendOpts) {
    return this.smtpSend.send(projectId, dto, undefined, opts);
  }

  async listMessages(projectId: string, dto: ListMessagesDto) {
    const where: Record<string, unknown> = { projectId };
    if (dto.mailboxId) where.mailboxId = dto.mailboxId;
    if (dto.folder) {
      if (dto.folder === 'inbox') where.isDraft = false;
      else if (dto.folder === 'drafts') where.isDraft = true;
    }
    if (dto.unread !== undefined) where.isRead = !dto.unread;

    const messages = await this.prisma.emailMessage.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: dto.limit ?? 50,
      skip: dto.offset ?? 0,
    });
    return messages.map(m => ({ ...m, sizeBytes: Number(m.sizeBytes) }));
  }

  async getMessage(projectId: string, messageId: string) {
    const message = await this.prisma.emailMessage.findFirst({
      where: { id: messageId, projectId },
    });
    if (!message) throw new NotFoundException('Message not found');
    return { ...message, sizeBytes: Number(message.sizeBytes) };
  }

  /**
   * Full delivery status including attempt history.
   * Uses (prisma as any) for new schema fields not yet in generated types.
   */
  async getMessageStatus(projectId: string, messageId: string) {
    const message = await this.prisma.emailMessage.findFirst({
      where: { id: messageId, projectId },
    });
    if (!message) throw new NotFoundException('Message not found');

    const attempts = await (this.prisma as any).emailDeliveryAttempt.findMany({
      where: { messageId },
      orderBy: { attempt: 'asc' },
    }).catch(() => []);

    return {
      id: message.id,
      status: message.status,
      failureType: (message as any).failureType ?? null,
      error: message.error ?? null,
      retryCount: (message as any).retryCount ?? 0,
      lastAttemptAt: (message as any).lastAttemptAt ?? null,
      nextRetryAt: (message as any).nextRetryAt ?? null,
      createdAt: message.createdAt,
      attempts,
    };
  }

  /**
   * Every message the project has — inbound and outbound — as the transfer
   * document. Chunked reads so a big history never loads whole.
   */
  async exportMessages(projectId: string): Promise<EmailMessageTransferDoc> {
    const pageSize = 500;
    const collected: Array<EmailMessageTransferDoc['messages'][number]> = [];
    for (let skip = 0; ; skip += pageSize) {
      const batch = await this.prisma.emailMessage.findMany({
        where: { projectId },
        orderBy: { createdAt: 'asc' },
        take: pageSize,
        skip,
        select: {
          from: true,
          to: true,
          subject: true,
          textBody: true,
          htmlBody: true,
          status: true,
          receivedAt: true,
          createdAt: true,
        },
      });
      for (const m of batch) {
        const direction = messageDirection(m.status);
        collected.push({
          from: m.from,
          to: m.to,
          subject: m.subject ?? undefined,
          text: m.textBody ?? undefined,
          html: m.htmlBody ?? undefined,
          direction,
          receivedAt: direction === 'in' ? m.receivedAt?.toISOString() : undefined,
          sentAt: direction === 'out' ? m.createdAt.toISOString() : undefined,
        });
      }
      if (batch.length < pageSize) break;
    }
    return {
      version: 1,
      exportedAt: new Date().toISOString(),
      projectId,
      messages: collected,
    };
  }

  /**
   * Import the transfer document — record-only. Each row becomes a message
   * row in the platform's own record; nothing is sent. Inbound rows land as
   * RECEIVED with their received time; outbound rows as SENT.
   *
   * Rows that are malformed for the platform (the DTO catches most) are
   * skipped and reported, never fail the whole file.
   */
  async importMessages(
    projectId: string,
    dto: ImportEmailMessagesDto,
  ): Promise<{ imported: number; skipped: number; errors: string[] }> {
    const errors: string[] = [];
    let imported = 0;
    let skipped = 0;

    for (let i = 0; i < dto.messages.length; i += 500) {
      const batch = dto.messages.slice(i, i + 500);
      const created = await this.prisma.emailMessage.createMany({
        data: batch.map((m) => {
          const isIn = m.direction === 'in';
          return {
            projectId,
            from: m.from,
            to: m.to,
            subject: (m.subject ?? '(imported message)').slice(0, 500),
            textBody: m.text ?? null,
            htmlBody: m.html ?? null,
            status: (isIn ? 'RECEIVED' : 'SENT') as EmailStatus,
            receivedAt: isIn
              ? m.receivedAt ? new Date(m.receivedAt) : new Date()
              : null,
          };
        }),
      });
      imported += created.count;
      const failed = dto.messages.length - created.count;
      if (failed > 0) {
        skipped += failed;
        errors.push(`row ${i + 1}: ${failed} row(s) could not be written`);
      }
    }

    return { imported, skipped, errors };
  }

  async markMessagesRead(projectId: string, dto: MarkMessagesReadDto) {
    await this.prisma.emailMessage.updateMany({
      where: { id: { in: dto.messageIds }, projectId },
      data: { isRead: dto.isRead },
    });
    return { updated: dto.messageIds.length };
  }

  async markMessageStarred(projectId: string, messageId: string, starred: boolean) {
    const message = await this.prisma.emailMessage.findFirst({ where: { id: messageId, projectId } });
    if (!message) throw new NotFoundException('Message not found');
    return this.prisma.emailMessage.update({ where: { id: messageId }, data: { isStarred: starred } });
  }

  async deleteMessages(projectId: string, dto: DeleteMessagesDto) {
    await this.prisma.emailMessage.deleteMany({
      where: { id: { in: dto.messageIds }, projectId },
    });
    return { deleted: dto.messageIds.length };
  }
}
