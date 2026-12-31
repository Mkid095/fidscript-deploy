/**
 * Email send worker — consumes from NATS JetStream and delivers via SMTP.
 *
 * Production execution plane:
 *   - Uses constructor-injected PrismaService (singleton, no per-message connect/disconnect)
 *   - Uses constructor-injected ConfigService (properly wired to process.env)
 *   - Delegates bounce classification to BounceParserService (single source of truth)
 *   - Injects tracking pixel + click redirects before SMTP send
 *   - Emits granular events (email.sent, email.bounced, email.failed) for webhook dispatch
 *
 * Ack policy: each message is ack'd after processing completes (success OR failure
 * that doesn't warrant NATS-level retry). Soft bounces schedule a new delayed job.
 */
import { Injectable, Logger, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '@/prisma/prisma.service';
import { EmailSendQueueService, EmailSendJob } from './email-send-queue.service';
import { EmailTrackingService } from '@/modules/email/services/email-tracking.service';
import { BounceParserService } from '@/modules/email/services/bounce-parser.service';
import { EmailReputationService } from '@/modules/email/services/email-reputation.service';
import { EventService } from '@/modules/events/event.service';
import { EmailOutboxArchiveService } from '@/modules/email/services/email-outbox-archive.service';
import { NatsConnection } from 'nats';

const EMAIL_SEND_STREAM = 'EMAIL_SEND';
const EMAIL_SEND_DURABLE = 'email-send-worker';
const MAX_RETRIES = 5;

@Injectable()
export class EmailSendWorkerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(EmailSendWorkerService.name);
  private nc: NatsConnection | null = null;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly queueService: EmailSendQueueService,
    private readonly trackingService: EmailTrackingService,
    private readonly bounceParser: BounceParserService,
    private readonly reputation: EmailReputationService,
    private readonly eventService: EventService,
    private readonly outboxArchive: EmailOutboxArchiveService,
  ) {}

  async onModuleInit() {
    // Wait for EventService to connect to NATS + queue service to create the consumer
    await new Promise<void>(resolve => setTimeout(resolve, 3000));
    this.nc = this.eventService.getNatsConnection();
    if (!this.nc) {
      this.logger.warn('NATS not connected — email send worker will not start');
      return;
    }
    this.running = true;
    this.consumeLoop();
    this.logger.log('EmailSendWorkerService started');
  }

  onModuleDestroy() {
    this.running = false;
    this.logger.log('EmailSendWorkerService stopped');
  }

  /**
   * Main consumer loop. Fetches messages from the durable consumer, processes them,
   * and acks after completion. Errors trigger a 1s backoff to avoid tight error loops.
   */
  private async consumeLoop() {
    if (!this.nc || !this.running) return;
    const js = this.nc.jetstream();

    let consumer: any;
    try {
      consumer = await js.consumers.get(EMAIL_SEND_STREAM, EMAIL_SEND_DURABLE);
    } catch {
      this.logger.warn('EMAIL_SEND consumer not found — will retry in 5s');
      await new Promise(r => setTimeout(r, 5000));
      if (this.running) this.consumeLoop();
      return;
    }

    while (this.running) {
      try {
        const msg = await consumer.next({ max_wait: 10000 });
        if (!msg) continue;

        const traceparent = msg.headers?.['traceparent']?.toString() ?? 'unknown';
        const job: EmailSendJob = JSON.parse(msg.data.toString());
        await this.processJob(job, traceparent);
        await msg.ack();
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        this.logger.error(`Consumer error: ${errMsg}`);
        await new Promise(r => setTimeout(r, 1000));
      }
    }
  }

  /**
   * Process a single email job end-to-end:
   *   1. Mark PROCESSING
   *   2. Inject trackers into HTML body
   *   3. Attempt SMTP delivery
   *   4. Delegate bounce classification to BounceParserService
   *   5. Record delivery attempt
   *   6. Update message status + schedule retry or suppress
   *   7. Emit granular event for webhook dispatch
   *
   * @param traceparent  W3C traceparent from NATS headers — included in all log lines
   */
  private async processJob(job: EmailSendJob, traceparent: string): Promise<void> {
    this.logger.log(`[trace:${traceparent}] Processing email job messageId=${job.messageId} attempt=${job.attempt}`);
    const startTime = Date.now();

    try {
      // Mark as PROCESSING
      await this.prisma.emailMessage.update({
        where: { id: job.messageId },
        data: { status: 'PROCESSING' as any, lastAttemptAt: new Date() } as any,
      }).catch(() => {});

      // Inject tracking pixel + click redirects into HTML body
      let htmlBody = job.html;
      if (htmlBody) {
        const trackingDomain = this.config.get<string>('PLATFORM_DOMAIN', 'deploy.fidscript.com');
        htmlBody = this.trackingService.injectTrackers(htmlBody, job.messageId, trackingDomain);
      }

      // Attempt SMTP delivery
      const result = await this.deliverEmail(job, htmlBody);
      const durationMs = Date.now() - startTime;

      // Delegate classification to BounceParserService (single source of truth)
      let status: string;
      let failureType: string | null = null;
      let errorMsg: string | undefined;

      if (result.accepted) {
        status = 'SENT';
        failureType = 'NONE';
      } else if (result.authFailure) {
        // The platform's own egress credential was rejected by Stalwart's
        // submission listener (535 / 5.7.8). That is a configuration error,
        // not a transient fault: retrying it through the 5× backoff schedule
        // just burns a day and buries the real cause behind a generic
        // PROVIDER_ERROR. Fail fast — DEAD now, with a precise, actionable
        // error — and let the operator fix the credential and drain it with
        // `fidscript email retry-dead` (or the API's .../messages/retry-dead).
        status = 'DEAD';
        failureType = 'SMTP_AUTH_FAILURE';
        errorMsg =
          `Outbound SMTP submission credential was rejected (535 5.7.8 — "Authentication credentials invalid"). ` +
          `The platform's mail-egress login to Stalwart is out of sync. Fix: align SMTP_SUBMISSION_USER / SMTP_SUBMISSION_PASS ` +
          `(or the Stalwart recovery-admin password) with the live Stalwart account, then verify with "fidscript email egress-health" ` +
          `and re-deliver the queued mail with "fidscript email retry-dead". ` +
          `Underlying error: ${result.error ?? 'unknown'}`;
      } else {
        // Use canonical bounce parser for classification + suppression
        const parsed = this.bounceParser.parse({
          rawResponse: result.error,
          recipient: job.to,
          messageId: job.messageId,
        });

        if (parsed.type === 'hard' || parsed.type === 'complaint') {
          status = 'BOUNCED';
          failureType = parsed.type === 'complaint' ? 'SPAM_REJECTED' : 'RECIPIENT_REJECTED';
          errorMsg = parsed.reason;
          // BounceParserService.process() handles suppression + event emission
          await this.bounceParser.process(parsed);
        } else if (parsed.type === 'soft' && job.attempt < MAX_RETRIES) {
          status = 'SOFT_BOUNCE';
          failureType = 'PROVIDER_ERROR';
          errorMsg = parsed.reason;
        } else if (job.attempt >= MAX_RETRIES) {
          status = 'DEAD';
          failureType = 'SYSTEM_ERROR';
          errorMsg = parsed.reason ?? 'Max retries exhausted';
        } else {
          status = 'SOFT_BOUNCE';
          failureType = 'PROVIDER_ERROR';
          errorMsg = parsed.reason;
        }
      }

      // Record delivery attempt
      await this.recordAttempt(job, {
        status,
        response: errorMsg,
        durationMs,
        failureType,
      });

      // File a "Sent" copy for accepted sends, so the message is visible under
      // "Sent" in webmail exactly like a manually-sent one. Best-effort: a
      // failure here never fails the (already-delivered) send — it just skips
      // the copy. The service swallows its own errors and returns null.
      let jmapMessageId: string | null = null;
      if (status === 'SENT') {
        jmapMessageId = await this.outboxArchive
          .archive({
            projectId: job.projectId,
            from: job.from,
            to: job.to ? [job.to] : undefined,
            subject: job.subject,
            text: job.text,
            html: job.html,
          })
          .catch(() => null);
      }

      // Update message status
      const updateData: Record<string, unknown> = {
        status,
        lastAttemptAt: new Date(),
        retryCount: job.attempt,
        failureType: failureType !== 'NONE' ? failureType : null,
      };
      if (errorMsg) updateData['error'] = errorMsg;
      if (jmapMessageId) updateData['jmapMessageId'] = jmapMessageId;

      if (status === 'SOFT_BOUNCE') {
        updateData['nextRetryAt'] = this.calcNextRetry(job.attempt);
        await this.prisma.emailMessage.update({
          where: { id: job.messageId },
          data: updateData as any,
        }).catch(() => {});
        // Schedule retry via NATS delayed publish
        await this.queueService.scheduleRetry(job);
      } else {
        updateData['nextRetryAt'] = null;
        await this.prisma.emailMessage.update({
          where: { id: job.messageId },
          data: updateData as any,
        }).catch(() => {});
      }

      // Emit GRANULAR event (not status_changed) so webhook dispatcher can map it
      if (status === 'SENT') {
        // Positive deliveries feed the owning domain's reputation. The bounce
        // and complaint sides already flow in via BounceParserService; without
        // this, clean domains get no credit and stay at their initial tier.
        if (job.senderDomainId) {
          await this.reputation
            .recordDelivery(job.senderDomainId, job.projectId)
            .catch((err: Error) => this.logger.warn(`reputation.recordDelivery: ${err.message}`));
        }
        await this.eventService.emit('email.sent', job.projectId, {
          messageId: job.messageId,
          to: job.to,
          from: job.from,
          subject: job.subject,
          attempt: job.attempt,
          durationMs,
        }, {});
      } else if (status === 'BOUNCED') {
        // email.bounced is already emitted by BounceParserService.process()
        // Don't double-emit
      } else if (status === 'DEAD' || status === 'FAILED') {
        await this.eventService.emit('email.failed', job.projectId, {
          messageId: job.messageId,
          to: job.to,
          from: job.from,
          failureType,
          error: errorMsg,
          attempts: job.attempt,
        }, {});
      }

      this.logger.log(
        `Email ${job.messageId} → ${status} (attempt ${job.attempt}, ${durationMs}ms)`,
      );
    } catch (err) {
      // Unexpected error — record as failed attempt, schedule retry if under limit
      const errMsg = err instanceof Error ? err.message : String(err);
      const durationMs = Date.now() - startTime;
      this.logger.error(`Job processing failed for ${job.messageId}: ${errMsg}`);

      await this.recordAttempt(job, {
        status: 'SOFT_BOUNCE',
        response: errMsg,
        durationMs,
        failureType: 'SYSTEM_ERROR',
      }).catch(() => {});

      if (job.attempt < MAX_RETRIES) {
        await this.queueService.scheduleRetry(job);
      } else {
        await this.prisma.emailMessage.update({
          where: { id: job.messageId },
          data: { status: 'DEAD' as any, error: errMsg, nextRetryAt: null } as any,
        }).catch(() => {});
      }
    }
  }

  /**
   * Deliver email via SMTP using constructor-injected ConfigService.
   * Returns raw SMTP result for the bounce parser to classify.
   */
  /**
   * Resolve the job's attachment specs to nodemailer attachment objects.
   * `contentUrl` is fetched in-network (the worker runs on the app network,
   * so private URLs reach it without public exposure); inline `content` is
   * decoded per `contentEncoding`. A `contentId` marks it inline so the HTML
   * body's `cid:` reference resolves. A failing URL is skipped with a
   * warning — the send is never dropped over one attachment.
   */
  private async resolveAttachments(job: EmailSendJob) {
    if (!job.attachments?.length) return undefined;
    const attachments: Array<Record<string, unknown>> = [];
    for (const att of job.attachments) {
      try {
        let content: Buffer;
        if (att.contentUrl) {
          const resp = await (await import('axios')).default.get(att.contentUrl, {
            responseType: 'arraybuffer',
            timeout: 15_000,
            maxContentLength: 10 * 1024 * 1024,
            maxBodyLength: 10 * 1024 * 1024,
          });
          content = Buffer.from(resp.data);
        } else {
          content = Buffer.from(att.content ?? '', att.contentEncoding ?? 'base64');
        }
        attachments.push({
          filename: att.filename,
          content,
          contentType: att.contentType || 'application/octet-stream',
          encoding: 'binary',
          // contentId present → nodemailer emits Content-ID; the HTML body
          // references it as cid:<contentId>.
          ...(att.contentId ? { contentId: att.contentId } : {}),
        });
      } catch (err) {
        this.logger.warn(
          `Attachment "${att.filename}" not delivered for ${job.messageId}: ${(err as Error).message}`,
        );
      }
    }
    return attachments.length > 0 ? attachments : undefined;
  }

  private async deliverEmail(job: EmailSendJob, htmlBody?: string): Promise<{ accepted: boolean; error?: string; authFailure?: boolean }> {
    const { createStalwartTransport } = await import('@/modules/email/common/stalwart-transport');

    const smtpHost = this.config.get<string>('STALWART_SMTP_HOST', 'fidscript_stalwart');
    const smtpPort = Number(this.config.get<string>('STALWART_SMTP_PORT', '465'));
    const smtpUser = this.config.get<string>('SMTP_SUBMISSION_USER', 'admin');

    // Load SMTP password from file (production) or env (dev)
    const tokenFile = this.config.get<string>('STALWART_ADMIN_TOKEN_FILE', '/run/secrets/stalwart_admin_token');
    let smtpPass = this.config.get<string>('SMTP_SUBMISSION_PASS', '');
    if (!smtpPass) {
      try {
        const fs = await import('fs');
        smtpPass = fs.readFileSync(tokenFile, 'utf8').trim();
      } catch {
        smtpPass = this.config.get<string>('STALWART_ADMIN_TOKEN', '');
      }
    }

    const attachments = await this.resolveAttachments(job);

    try {
      const transporter = await createStalwartTransport({
        host: smtpHost,
        port: smtpPort,
        user: smtpUser,
        pass: smtpPass,
      });
      const result = await transporter.sendMail({
        from: job.from,
        // Envelope MAIL FROM (Return-Path). Pinned to the platform bounce
        // domain when returnPath is set, so bounces + DNSBL reputation land
        // there rather than on the customer's visible From domain. DKIM still
        // signs for the From domain, keeping DMARC alignment intact.
        sender: job.returnPath || job.from,
        to: job.to,
        subject: job.subject,
        text: job.text,
        html: htmlBody,
        replyTo: job.replyTo,
        ...(attachments ? { attachments } : {}),
      });
      return { accepted: (result.accepted ?? [job.to]).length > 0 };
    } catch (err) {
      const e = err as Error & { code?: string; command?: string };
      const msg = e?.message ?? String(err);
      // An SMTP AUTH rejection (535 / "Invalid login" / "Authentication
      // credentials invalid" / nodemailer EAUTH) means the platform's egress
      // credential is out of sync with Stalwart. That is a config error, not a
      // transient network fault: retrying it 5× over the backoff schedule is
      // pointless and it buries the real cause behind a generic PROVIDER_ERROR.
      // Flag it so the caller marks the message DEAD with SMTP_AUTH_FAILURE
      // immediately and tells the operator exactly what to check.
      const authFailure =
        e?.code === 'EAUTH' ||
        /535|Invalid login|Authentication credentials invalid|Authentication failed|5\.7\.8/i.test(msg);
      return { accepted: false, error: msg, authFailure };
    }
  }

  private async recordAttempt(
    job: EmailSendJob,
    result: { status: string; response?: string; durationMs: number; failureType: string | null },
  ): Promise<void> {
    try {
      await (this.prisma as any).emailDeliveryAttempt.create({
        data: {
          messageId: job.messageId,
          attempt: job.attempt,
          provider: 'stalwart',
          status: result.status,
          response: result.response,
          durationMs: result.durationMs,
          failureType: result.failureType,
        },
      });
    } catch (err) {
      this.logger.warn(`Failed to record delivery attempt: ${(err as Error).message}`);
    }
  }

  private calcNextRetry(attempt: number): Date {
    const delays: Record<number, number> = {
      1: 0,
      2: 30 * 60,
      3: 2 * 60 * 60,
      4: 8 * 60 * 60,
      5: 24 * 60 * 60,
    };
    const delaySeconds = delays[attempt + 1] ?? delays[5] ?? 86400;
    return new Date(Date.now() + delaySeconds * 1000);
  }
}
