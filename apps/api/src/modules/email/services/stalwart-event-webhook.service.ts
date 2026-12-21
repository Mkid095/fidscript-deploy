/**
 * StalwartEventWebhookService — the platform's native receiver for Stalwart's
 * telemetry webhooks.
 *
 * Stalwart's webhook posts a single envelope `{ events: [ {id, createdAt,
 * type, data} ] }` to one URL (this build cannot filter events per webhook,
 * and cannot sign them — the JAPI only accepts `signatureKey: {None}` — so
 * the registration carries a static auth header instead: the existing
 * STALWART_WEBHOOK_SECRET, sent as `x-stalwart-webhook`).
 *
 * Authentication is a constant-time token compare of that header. The
 * existing `x-stalwart-signature` HMAC endpoints (`/email/events/bounce`,
 * `/complaint`) are unchanged; this is the path that actually fires.
 *
 * Event dispatch (defensive on every `data` key — Stalwart's per-event data
 * shape varies and none of it is required):
 *   - delivery.delivered        -> message -> DELIVERED
 *   - delivery.dsn-perm-fail / dsn-temp-fail / double-bounce
 *                                 -> the bounce pipeline (BounceHandlerService:
 *                                    status + suppression + abuse + reputation)
 *   - incoming-report.abuse-report -> the complaint pipeline (FBL)
 */
import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import * as fs from 'fs';
import { PrismaService } from '@/prisma/prisma.service';
import { EventService } from '@/modules/events/event.service';
import { BounceHandlerService } from './bounce-handler.service';

export interface StalwartEvent {
  id: string;
  createdAt?: string;
  type: string;
  data?: Record<string, unknown>;
}

@Injectable()
export class StalwartEventWebhookService {
  private readonly logger = new Logger(StalwartEventWebhookService.name);

  constructor(
    private prisma: PrismaService,
    private config: ConfigService,
    private events: EventService,
    private bounceHandler: BounceHandlerService,
  ) {}

  /** Constant-time compare of the static auth header against the shared secret. */
  verifyToken(token: string | undefined): void {
    const secret = this.secret();
    if (!secret || !token) {
      throw new UnauthorizedException('Webhook token missing (both sides must have STALWART_WEBHOOK_SECRET)');
    }
    const a = Buffer.from(token, 'utf8');
    const b = Buffer.from(secret, 'utf8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      throw new UnauthorizedException('Invalid webhook token');
    }
  }

  private secret(): string {
    const fromEnv = this.config.get<string>('STALWART_WEBHOOK_SECRET', '');
    if (fromEnv) return fromEnv.trim();
    const file = this.config.get<string>(
      'STALWART_WEBHOOK_SECRET_FILE',
      '/run/secrets/stalwart_webhook_secret',
    );
    try {
      if (!fs.existsSync(file)) return '';
      return fs.readFileSync(file, 'utf8').trim();
    } catch {
      return '';
    }
  }

  /** The auth header Stalwart's registration must carry (see the webhook self-heal). */
  get headerName(): string {
    return 'x-stalwart-webhook';
  }

  /**
   * Process one envelope. Returns the per-event outcome so the caller can
   * report what landed where. Unknown event types are skipped, not failed.
   */
  async process(envelope: { events?: StalwartEvent[] }): Promise<Array<{ type: string; handled: boolean }>> {
    const results: Array<{ type: string; handled: boolean }> = [];
    for (const event of envelope.events ?? []) {
      results.push({ type: event.type, handled: await this.dispatch(event).catch((err) => {
        this.logger.warn(`event ${event.type}: ${(err as Error).message}`);
        return false;
      }) });
    }
    return results;
  }

  private async dispatch(event: StalwartEvent): Promise<boolean> {
    switch (event.type) {
      case 'delivery.delivered':
        return this.onDelivered(event);
      case 'delivery.dsn-perm-fail':
      case 'delivery.dsn-temp-fail':
      case 'delivery.double-bounce':
      case 'delivery.failed':
        return this.onDsn(event);
      case 'incoming-report.abuse-report':
      case 'incoming-report.fraud-report':
        return this.onAbuseReport(event);
      default:
        return false;
    }
  }

  private async onDelivered(event: StalwartEvent): Promise<boolean> {
    const data = event.data ?? {};
    const messageId = pickString(data, ['messageId', 'message_id']);
    const recipient = pickString(data, ['to', 'recipient', 'envelope.rcpt']);
    if (!messageId && !recipient) return false;

    // Primary correlation: Stalwart's own message id (its JMAP Message-ID).
    // Fallback: the recipient address — real Stalwart DSN payloads sometimes
    // carry the DSN's own id rather than the original's, and the recipient is
    // what the delivery is actually about.
    let message = messageId
      ? await this.prisma.emailMessage.findFirst({ where: { jmapMessageId: messageId } })
      : null;
    if (!message && recipient) {
      message = await this.prisma.emailMessage.findFirst({
        where: { to: recipient.toLowerCase() },
        orderBy: { createdAt: 'desc' },
      });
    }
    if (!message) return false;

    await this.prisma.emailMessage.update({
      where: { id: message.id },
      data: { status: 'DELIVERED' as never },
    }).catch(() => undefined);
    await this.events.emit(
      'email.delivered',
      message.projectId,
      { messageId: message.id, to: message.to, stalwartEvent: event.type },
      {},
    );
    this.logger.log(`Stalwart DSN: ${message.id} DELIVERED`);
    return true;
  }

  private async onDsn(event: StalwartEvent): Promise<boolean> {
    const data = event.data ?? {};
    const status = pickString(data, ['status', 'dsnStatus']);
    const diagnostic = pickString(data, ['diagnosticType', 'diagnostic']);
    const messageId = pickString(data, ['messageId', 'message_id']);
    const recipient =
      pickString(data, ['to', 'recipient']) ??
      pickString(data, ['envelope.rcpt']) ??
      nestedString(data, 'envelope', 'rcpt');
    if (!recipient) return false;

    const isPermanent = event.type === 'delivery.dsn-perm-fail' || event.type === 'delivery.double-bounce';
    const code = status?.split('.')[0];
    await this.bounceHandler.handleBounce({
      messageId: messageId ?? '',
      to: recipient,
      error: diagnostic || status || event.type,
      code: code ? `5${code}`.slice(0, 3) : undefined,
    });
    // The BounceHandler only suppresses when it recognised a hard bounce in
    // the text; a DSN permanent failure is authoritative regardless.
    if (isPermanent) {
      await this.suppressRecipient(recipient, 'BOUNCE');
    }
    this.logger.log(`Stalwart DSN: ${event.type} for ${recipient} (status=${status ?? '?'})`);
    return true;
  }

  private async onAbuseReport(event: StalwartEvent): Promise<boolean> {
    const data = event.data ?? {};
    const email =
      nestedString(data, 'arf', 'mailbox') ??
      pickString(data, ['mailbox', 'complainAs', 'complain_as', 'email']);
    if (!email || !email.includes('@')) return false;

    await this.bounceHandler.handleComplaint({
      email,
      userAgent: pickString(data, ['userAgent', 'user_agent']),
    });
    this.logger.log(`Stalwart FBL: complaint for ${email}`);
    return true;
  }

  private async suppressRecipient(recipient: string, reason: 'BOUNCE'): Promise<void> {
    const domainName = recipient.split('@')[1];
    if (!domainName) return;
    const emailDomain = await this.prisma.emailDomain.findFirst({ where: { domain: domainName } });
    if (!emailDomain) return;
    await this.prisma.emailSuppression.upsert({
      where: { domainId_email: { domainId: emailDomain.id, email: recipient.toLowerCase() } },
      create: { domainId: emailDomain.id, email: recipient.toLowerCase(), reason },
      update: { reason },
    }).catch(() => undefined);
  }
}

/** `data.a ?? data.b` — first key that holds a string. */
function pickString(data: Record<string, unknown>, keys: string[]): string | undefined {
  for (const k of keys) {
    const v = data[k];
    if (typeof v === 'string' && v) return v;
  }
  return undefined;
}

function nestedString(data: Record<string, unknown>, outer: string, inner: string): string | undefined {
  const obj = data[outer];
  if (obj && typeof obj === 'object') {
    const v = (obj as Record<string, unknown>)[inner];
    if (typeof v === 'string' && v) return v;
  }
  return undefined;
}
