import { Injectable, Logger, OnApplicationBootstrap, OnModuleInit } from '@nestjs/common';
import { RedisService } from '@/modules/redis/redis.service';
import { EmailActivationQueueService } from './email-activation-queue.service';
import { EmailActivationService } from './email-activation.service';

const LOCK_KEY = 'email-activation:sweeper:lock';
const LOCK_TTL_MS = 30_000;
const SWEEP_INTERVAL_MS = 30_000;

/**
 * Keeps the activation loop alive across restarts.
 *
 * Every API process runs this; the Redis lock makes sure only one does real
 * work in a given window. On boot it immediately re-enqueues anything that
 * was mid-flight (so a propagation wait is not lost to a restart), and then
 * every interval it picks up whatever has come due.
 */
@Injectable()
export class EmailActivationSweeperService implements OnModuleInit, OnApplicationBootstrap {
  private readonly logger = new Logger(EmailActivationSweeperService.name);

  constructor(
    private redis: RedisService,
    private queue: EmailActivationQueueService,
    private activation: EmailActivationService,
  ) {}

  onModuleInit() {
    // After NATS is up (the queue service waits for it), start sweeping.
    setTimeout(() => {
      this.sweep().catch(() => undefined);
      setInterval(() => {
        this.sweep().catch((err) =>
          this.logger.error(`[email-activation-sweeper] error: ${err instanceof Error ? err.message : err}`),
        );
      }, SWEEP_INTERVAL_MS).unref?.();
      this.logger.log('EmailActivationSweeperService initialised');
    }, 5000);
  }

  onApplicationBootstrap() {
    // Resume in-flight runs immediately on boot (the main restart-recovery
    // path), independent of the module-init delay.
    this.sweep().catch(() => undefined);
  }

  private async sweep() {
    const token = crypto.randomUUID();
    const acquired = await this.redis.acquireLock(LOCK_KEY, token, LOCK_TTL_MS);
    if (!acquired) return; // another replica is sweeping this window
    try {
      const ids = await this.activation.dueRunIds(50);
      for (const id of ids) {
        await this.queue.enqueue(id);
      }
      if (ids.length > 0) {
        this.logger.log(`[email-activation-sweeper] enqueued ${ids.length} due run(s)`);
      }
    } finally {
      await this.redis.releaseLock(LOCK_KEY, token).catch(() => undefined);
    }
  }
}
