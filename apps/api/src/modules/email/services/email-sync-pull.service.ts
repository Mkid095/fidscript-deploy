/**
 * Email sync pull — OnModuleInit / OnModuleDestroy lifecycle + tick loop.
 * Per-account poll work is delegated to EmailSyncPollService.
 */
import {
  Injectable, Logger, OnModuleInit, OnModuleDestroy,
} from '@nestjs/common';
import { EmailSyncStateService } from './email-sync-state.service';
import { EmailSyncPollService } from './email-sync-poll.service';

/** Busy cadence — right after real work, or while mail keeps arriving. */
const POLL_INTERVAL_MS = 8_000;
/** Idle cadence — an account with no new mail re-checks after this. */
const IDLE_INTERVAL_MS = 60_000;

@Injectable()
export class EmailSyncPullService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(EmailSyncPullService.name);
  private timer: ReturnType<typeof setInterval> | null = null;
  private polling = false;
  /**
   * Per-account next-due timestamp for the adaptive backoff: busy accounts
   * (a cycle found new mail) are re-polled every POLL_INTERVAL_MS; idle
   * ones wait IDLE_INTERVAL_MS. Without it, every account pays a JMAP
   * round-trip on every tick regardless of whether anything changed.
   */
  private nextDue = new Map<string, number>();

  constructor(
    private state: EmailSyncStateService,
    private poll: EmailSyncPollService,
  ) {}

  onModuleInit() { this.startPolling(); }
  onModuleDestroy() { this.stopPolling(); }

  private startPolling() {
    this.logger.log(`Starting JMAP email sync — polling every ${POLL_INTERVAL_MS}ms (idle accounts back off to ${IDLE_INTERVAL_MS}ms)`);
    this.timer = setInterval(() => this.pollAll(), POLL_INTERVAL_MS);
  }

  private stopPolling() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
      this.logger.log('JMAP email sync stopped');
    }
  }

  async pollAll(): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    try {
      const accountIds = await this.state.findActiveAccountIds();
      const now = Date.now();
      for (const accountId of accountIds) {
        const due = this.nextDue.get(accountId);
        if (due !== undefined && due > now) continue;
        let didWork = false;
        try {
          const result = await this.poll.pollAccount(accountId);
          didWork = result.didWork;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          this.logger.error(`Poll failed for account ${accountId}: ${msg}`);
        } finally {
          this.nextDue.set(accountId, now + (didWork ? POLL_INTERVAL_MS : IDLE_INTERVAL_MS));
        }
      }
    } finally {
      this.polling = false;
    }
  }

  /**
   * Manual trigger (webhook / facade) — forces the cycle for one account
   * even if it is mid-backoff, and re-arms it from the result.
   */
  async pollAccount(accountId: string): Promise<void> {
    this.nextDue.delete(accountId);
    await this.poll.pollAccount(accountId);
  }
}
