import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import {
  NatsConnection,
  JetStreamClient,
  JetStreamManager,
  AckPolicy,
  headers,
} from 'nats';
import { EventService } from '@/modules/events/event.service';

const EMAIL_ACTIVATION_STREAM = 'EMAIL_ACTIVATION';
const EMAIL_ACTIVATION_SUBJECT = 'email.activation';
const EMAIL_ACTIVATION_DURABLE = 'email-activation-worker';

export interface EmailActivationJob {
  runId: string;
  enqueuedAt: string;
  attempt?: number;
}

/**
 * The queue a propagation tick flows through. Mirrors the domain-recon
 * queue: a durable stream + consumer, so an in-flight activation survives an
 * API restart.
 */
@Injectable()
export class EmailActivationQueueService implements OnModuleInit {
  private readonly logger = new Logger(EmailActivationQueueService.name);
  private nc: NatsConnection | null = null;
  private js: JetStreamClient | null = null;
  private jsm: JetStreamManager | null = null;

  constructor(private readonly eventService: EventService) {}

  async onModuleInit() {
    await new Promise<void>((resolve) => setTimeout(resolve, 2500));
    this.nc = this.eventService.getNatsConnection();
    if (!this.nc) {
      this.logger.warn('NATS not connected — email activation queue will not function');
      return;
    }
    this.js = this.nc.jetstream();
    this.jsm = await this.nc.jetstreamManager();
    await this.ensureStream();
    this.logger.log('EmailActivationQueueService connected to NATS');
  }

  private async ensureStream() {
    if (!this.jsm) return;
    try {
      await this.jsm.streams.add({
        name: EMAIL_ACTIVATION_STREAM,
        subjects: [`${EMAIL_ACTIVATION_SUBJECT}.>`],
        max_bytes: 100 * 1024 * 1024,
        max_age: 7 * 24 * 60 * 60 * 1_000_000_000,
        storage: 'file' as never,
      });
    } catch (err) {
      if (!(err as Error).message?.includes('already exists')) {
        this.logger.warn(`EMAIL_ACTIVATION stream setup: ${(err as Error).message}`);
      }
    }
    try {
      await this.jsm.consumers.add(EMAIL_ACTIVATION_STREAM, {
        name: EMAIL_ACTIVATION_DURABLE,
        durable_name: EMAIL_ACTIVATION_DURABLE,
        ack_policy: AckPolicy.Explicit,
        ack_wait: 120,
        max_deliver: 5,
        max_ack_pending: 10,
        filter_subject: `${EMAIL_ACTIVATION_SUBJECT}.>`,
      });
    } catch (err) {
      this.logger.warn(`EMAIL_ACTIVATION consumer setup: ${(err as Error).message}`);
    }
  }

  async enqueue(runId: string, delaySeconds?: number, attempt = 1): Promise<void> {
    if (!this.js) return; // no NATS: the sweeper + worker are inert, not fatal
    const job: EmailActivationJob = { runId, enqueuedAt: new Date().toISOString(), attempt };
    const h = headers();
    h.set('x-run-id', runId);
    if (delaySeconds && delaySeconds > 0) {
      h.set('Nats-Delay', String(Math.floor(Math.min(delaySeconds, 604_800) * 1_000_000_000)));
    }
    await this.js.publish(`${EMAIL_ACTIVATION_SUBJECT}.${runId}`, JSON.stringify(job), {
      headers: h,
    });
  }

  async getConsumer() {
    if (!this.js) return null;
    try {
      return await this.js.consumers.get(EMAIL_ACTIVATION_STREAM, EMAIL_ACTIVATION_DURABLE);
    } catch {
      try {
        await this.jsm?.consumers.add(EMAIL_ACTIVATION_STREAM, {
          durable_name: EMAIL_ACTIVATION_DURABLE,
          ack_policy: 'explicit' as never,
          ack_wait: 2 * 60 * 1_000_000_000,
          max_deliver: 5,
        });
        return await this.js.consumers.get(EMAIL_ACTIVATION_STREAM, EMAIL_ACTIVATION_DURABLE);
      } catch {
        return null;
      }
    }
  }
}
