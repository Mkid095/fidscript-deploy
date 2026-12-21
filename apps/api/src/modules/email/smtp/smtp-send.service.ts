/**
 * SMTP send enqueueing — validates, creates EmailMessage record, and
 * enqueues to NATS JetStream for async delivery by the
 * EmailSendWorkerService.
 *
 * All rate limiting, reputation checks, and abuse detection run BEFORE
 * enqueue. Actual SMTP delivery is handled by the worker.
 *
 * Split into:
 *   - SmtpSendPrecheckService — sender identity + suppression lookups
 *   - SmtpSendService (this) — orchestration: rate limit, reputation,
 *     enqueue, emit queued event
 */
import { Injectable, NotFoundException, BadRequestException, ForbiddenException, HttpException } from '@nestjs/common';
import * as crypto from 'crypto';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '@/prisma/prisma.service';
import { EventService } from '@/modules/events/event.service';
import { EmailRateLimitService } from '@/modules/email/services/email-rate-limit.service';
import { EmailReputationService } from '@/modules/email/services/email-reputation.service';
import { AbuseDetectionService } from '@/modules/email/services/abuse-detection.service';
import { EmailSendQueueService } from '@/modules/email/services/queue/email-send-queue.service';
import { SendEmailDto } from '@/modules/email/dto/send-email.dto';
import { SmtpSendPrecheckService, SmtpSendOpts } from './smtp-send-precheck.service';

/** Hard caps: keep the NATS job well under the stream's 8 MB max payload. */
const MAX_ATTACHMENTS = 10;
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024; // 10 MB each
const MAX_ATTACHMENTS_TOTAL_BYTES = 15 * 1024 * 1024; // 15 MB total per message

@Injectable()
export class SmtpSendService {
  constructor(
    private prisma: PrismaService,
    private configService: ConfigService,
    private eventService: EventService,
    private rateLimit: EmailRateLimitService,
    private reputation: EmailReputationService,
    private abuse: AbuseDetectionService,
    private sendQueue: EmailSendQueueService,
    private precheck: SmtpSendPrecheckService,
  ) {}

  /**
   * Validate the attachment set before it rides the queue: cap the count and
   * total byte budget, and mint a `contentId` on any inline attachment the
   * caller left one off (so an HTML `cid:` reference without one still
   * resolves). The raw bytes stay in the job — JetStream has an 8 MB payload
   * ceiling and the caps above keep us far under it.
   */
  private async prepareAttachments(
    dto: SendEmailDto,
  ): Promise<import('@/modules/email/services/queue/email-send-queue.service').EmailSendJobAttachment[] | undefined> {
    const atts = dto.attachments;
    if (!atts || atts.length === 0) return undefined;
    if (atts.length > MAX_ATTACHMENTS) {
      throw new BadRequestException(`At most ${MAX_ATTACHMENTS} attachments per message`);
    }
    let total = 0;
    for (const a of atts) {
      if (a.contentUrl) continue; // fetched at delivery, counted by its own ceiling
      const bytes = Buffer.from(a.content ?? '', a.contentEncoding ?? 'base64');
      if (bytes.length > MAX_ATTACHMENT_BYTES) {
        throw new BadRequestException(`Attachment "${a.filename}" exceeds ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB`);
      }
      total += bytes.length;
    }
    if (total > MAX_ATTACHMENTS_TOTAL_BYTES) {
      throw new BadRequestException(`Attachments exceed the ${MAX_ATTACHMENTS_TOTAL_BYTES / 1024 / 1024} MB total limit`);
    }
    for (const a of atts) {
      if (a.contentId === undefined && !a.contentUrl) a.contentId = crypto.randomUUID();
    }
    return atts.map((a) => ({
      filename: a.filename,
      content: a.content,
      contentEncoding: a.contentEncoding,
      contentUrl: a.contentUrl,
      contentType: a.contentType,
      contentId: a.contentId,
    }));
  }

  async send(
    projectId: string,
    dto: SendEmailDto,
    ipAddress?: string,
    opts?: SmtpSendOpts,
  ) {
    await this.precheck.assertProjectExists(projectId);
    const enforceActive = opts?.enforceActive !== false;
    const fromDomain = SmtpSendPrecheckService.extractDomain(dto.from);

    // ── 1. Rate limit check (all levels: IP → project → API key → domain) ──
    if (dto.apiKeyId) {
      const limitResult = await this.rateLimit.checkAll(
        dto.apiKeyId, projectId, fromDomain, ipAddress ?? 'unknown',
      );
      if (!limitResult.allowed) {
        const err = new HttpException(limitResult.reason ?? 'Rate limit exceeded', 429);
        (err as HttpException & { headers: Record<string, string> }).headers = {
          'Retry-After': String(limitResult.retryAfterSeconds ?? 60),
          'X-RateLimit-Limit': String(limitResult.limit ?? 0),
          'X-RateLimit-Remaining': String(limitResult.remaining ?? 0),
        };
        throw err;
      }
    }

    // ── 2. Sender-domain ownership (the cross-tenant boundary) ──
    // A project may only send as addresses on domains it owns. This closes the
    // hole where one project's key could send as another's domain — which
    // Stalwart's relaxed submission policy would accept and DKIM-sign.
    const owned = await this.precheck.assertSenderDomainOwnership(projectId, dto.from);
    const senderDomainId = owned?.domainId;
    if (owned) {
      if (owned.status === 'FAILED') {
        throw new BadRequestException(
          `Sender domain ${owned.fromDomain} is in FAILED status and cannot send`,
        );
      }
      if (enforceActive && owned.status !== 'ACTIVE') {
        throw new BadRequestException(
          `Sender domain must be ACTIVE. Current status: ${owned.status}`,
        );
      }

      // ── 3. Reputation + suppression checks (on the owned domain, always) ──
      const repResult = await this.reputation.checkDomain(owned.domainId, projectId);
      if (!repResult.allowed) throw new ForbiddenException(repResult.reason);
      if (repResult.delayMs) {
        await new Promise((resolve) => setTimeout(resolve, repResult.delayMs));
      }

      const suppressed = await this.precheck.findSuppressionForRecipient(owned.fromDomain, dto.to);
      if (suppressed) {
        throw new ForbiddenException(
          `Recipient ${dto.to} is suppressed (${suppressed.reason}). Cannot send.`,
        );
      }
    }

    // Attribution: caller-owned sender identity (never gates the send).
    const identity = await this.precheck.resolveOwnedSenderIdentity(projectId, dto.from);

    const from = dto.from
      ?? this.configService.get<string>('SMTP_FROM', 'noreply@localhost')
      ?? 'noreply@localhost';
    // Pinned envelope return-path: when set, bounces + DNSBL reputation land on
    // the platform's own bounce domain instead of the customer's From domain.
    // DKIM still signs for the From domain, so DMARC alignment holds via DKIM.
    // Falls back to `from` (legacy behavior) when EMAIL_RETURN_PATH is unset.
    const returnPath = this.configService.get<string>('EMAIL_RETURN_PATH') || from;

    // ── 4. Create the message record in QUEUED state ──
    const emailMessage = await this.prisma.emailMessage.create({
      data: {
        projectId,
        senderIdentityId: identity?.senderIdentityId,
        from,
        to: dto.to,
        subject: dto.subject,
        textBody: dto.text,
        htmlBody: dto.html,
        status: 'QUEUED',
        retryCount: 0,
      },
    });

    // ── 5. Enqueue to NATS ──
    const attachments = await this.prepareAttachments(dto);
    await this.sendQueue.enqueue({
      messageId: emailMessage.id,
      projectId, from, to: dto.to, subject: dto.subject,
      text: dto.text, html: dto.html, replyTo: dto.replyTo,
      ...(attachments ? { attachments } : {}),
      returnPath,
      senderDomainId,
      apiKeyId: dto.apiKeyId, attempt: 1,
    });

    // ── 6. Record usage (daily/monthly DB quota) ──
    if (dto.apiKeyId) {
      await this.rateLimit.recordUsage(dto.apiKeyId, projectId, fromDomain);
    }

    // ── 7. Abuse detection: track send for growth spike ──
    if (senderDomainId) {
      await this.abuse.onSend(senderDomainId, projectId);
    }

    // ── 8. Emit queued event ──
    await this.eventService.emit('email.queued', projectId, {
      messageId: emailMessage.id, to: dto.to, from,
    }, {});

    return {
      messageId: emailMessage.id,
      accepted: [dto.to],
      status: 'QUEUED',
      error: undefined,
    };
  }
}
