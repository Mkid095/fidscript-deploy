import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { EmailActivationQueueService, EmailActivationJob } from './email-activation-queue.service';
import { EmailActivationService } from './email-activation.service';

const RETRY_MS = 30_000;

/**
 * The propagation loop. Consumes activation ticks, advances the run, and
 * schedules the next one. Because every step is idempotent and the run row
 * carries `nextCheckAt`, a tick that finds the work already done is a no-op,
 * and a restart simply re-ticks from the persisted state.
 */
@Injectable()
export class EmailActivationWorkerService implements OnModuleInit {
  private readonly logger = new Logger(EmailActivationWorkerService.name);
  private running = false;

  constructor(
    private readonly queue: EmailActivationQueueService,
    private readonly activation: EmailActivationService,
  ) {}

  async onModuleInit() {
    await new Promise<void>((resolve) => setTimeout(resolve, 4000));
    this.running = true;
    this.logger.log('EmailActivationWorkerService started');
    this.poll();
  }

  private async poll() {
    while (this.running) {
      try {
        await this.processBatch();
      } catch (err) {
        this.logger.error(`[email-activation-worker] poll error: ${err instanceof Error ? err.message : err}`);
        await new Promise<void>((resolve) => setTimeout(resolve, 5000));
      }
    }
  }

  private async processBatch() {
    const consumer = await this.queue.getConsumer();
    if (!consumer) {
      await new Promise<void>((resolve) => setTimeout(resolve, 5000));
      return;
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const batch = await consumer.fetch({ max_messages: 5, expires: 5000 } as any);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for await (const msg of batch as any) {
      let job: EmailActivationJob;
      try {
        job = JSON.parse(msg.data.toString());
      } catch {
        await msg.ack();
        continue;
      }
      try {
        const run = await this.activation.findById(job.runId);
        if (!run) {
          // The domain (and its runs) are gone: nothing to tick.
          await msg.ack();
          continue;
        }
        await this.activation.tick(job.runId);
        const after = await this.activation.findById(job.runId);
        const stillWaiting =
          after &&
          !['ACTIVE', 'FAILED', 'ACTION_REQUIRED'].includes(after.state);
        if (stillWaiting && after.nextCheckAt && after.nextCheckAt.getTime() > Date.now()) {
          const delay = Math.ceil((after.nextCheckAt.getTime() - Date.now()) / 1000);
          await this.queue.enqueue(job.runId, delay, job.attempt ?? 1);
        } else if (stillWaiting) {
          await this.queue.enqueue(job.runId, Math.round(RETRY_MS / 1000), (job.attempt ?? 1) + 1);
        }
        await msg.ack();
      } catch (err) {
        this.logger.error(
          `[email-activation] tick failed runId=${job.runId}: ${err instanceof Error ? err.message : err}`,
        );
        await msg.ack(); // a tick error is retried by the sweeper, not by re-delivery
      }
    }
  }

  stop() {
    this.running = false;
  }
}
