import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/**
 * How many builds may run at once.
 *
 * A `docker build` is heavy — it compiles, installs and bundles — and the
 * platform's own box is often a small one. Two builds at once on two cores
 * do not run twice as fast; they fight each other, and they can push the
 * machine into swap, which slows the API down with them.
 *
 * Deployments beyond the cap wait in QUEUED, which is what that state is
 * for. A project already waits for its own previous deployment; this is the
 * same idea across projects.
 *
 * The one rule that keeps the queue from ever stalling: a slot is ALWAYS
 * given back. The caller releases it in a `finally`, and that is
 * backstopped by the watchdog below. A build that hangs (buildkit stalling
 * on a memory-starved box, a docker call that never returns) would otherwise
 * hold its slot for the life of the process and park every later build —
 * which is exactly the wedge this service is built to make impossible. The
 * watchdog force-releases any slot held past `MAX_SLOT_HOLD_MS`, so the
 * worst case is a bounded stall, not a permanent wedge. The *row* of a
 * stalled build is separately recovered by the lane's five-minute lease
 * watchdog; this is only what frees the *slot* so the line keeps moving.
 */
@Injectable()
export class BuildConcurrencyService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(BuildConcurrencyService.name);

  /** How many slots are held right now. */
  private held = 0;

  /**
   * One entry per held slot, recorded the moment it was grabbed. The
   * timestamp is what lets the watchdog tell a busy slot from a hung one.
   */
  private readonly holdSince = new Map<number, number>();
  private nextToken = 0;

  /** How many times the watchdog has had to force-release a hung slot. */
  private forceReleased = 0;

  /** The deployments waiting for a slot, in the order they asked. */
  private readonly waiting: Array<() => void> = [];

  private watchdog: NodeJS.Timeout | null = null;

  constructor(private configService: ConfigService) {}

  /** The cap. One build at a time on a small box, two by default. */
  get maxConcurrent(): number {
    const configured = Number(this.configService.get<string>('MAX_CONCURRENT_BUILDS', '2'));
    return Number.isFinite(configured) && configured >= 1 ? Math.floor(configured) : 2;
  }

  /** How many builds are running right now. */
  get activeCount(): number {
    return this.held;
  }

  /** How many are waiting for a slot. */
  get waitingCount(): number {
    return this.waiting.length;
  }

  /**
   * How many slots the watchdog has force-released since boot. Anything
   * above zero means a build hung long enough to trip the bound — a signal
   * the box is under pressure, worth surfacing on the dashboard.
   */
  get forcedReleases(): number {
    return this.forceReleased;
  }

  /**
   * The hard bound on a single slot hold, in milliseconds. A full build on a
   * small box is slow, but never *this* slow: past it the holder is hung and
   * its slot is taken back. Configurable via `MAX_SLOT_HOLD_MS`.
   */
  private get slotMaxHoldMs(): number {
    const configured = Number(
      this.configService.get<string>('MAX_SLOT_HOLD_MS', '2700000'),
    );
    return Number.isFinite(configured) && configured > 0
      ? Math.floor(configured)
      : 2_700_000; // 45 minutes by default
  }

  /** The watchdog starts with the app: it is what makes a permanent wedge impossible. */
  onModuleInit(): void {
    this.watchdog = setInterval(() => this.sweepHolds(), 30_000);
    // The app must be able to shut down without this timer holding the
    // event loop open (the spec and the Nest lifecycle both lean on it).
    if (typeof this.watchdog.unref === 'function') this.watchdog.unref();
  }

  onModuleDestroy(): void {
    if (this.watchdog) clearInterval(this.watchdog);
    this.watchdog = null;
  }

  /**
   * Wait for a build slot.
   *
   * @returns the function that gives the slot back. It is safe to call more
   *          than once.
   */
  async acquire(): Promise<() => void> {
    if (this.held < this.maxConcurrent) {
      return this.grabSlot();
    }

    this.logger.log(
      `[queue] All ${this.maxConcurrent} build slots are busy — waiting ` +
        `(${this.waiting.length + 1} queued)`,
    );

    await new Promise<void>((resolve) => {
      this.waiting.push(resolve);
    });

    return this.grabSlot();
  }

  /** Take a slot and remember when it was grabbed, so the watchdog can find a hang. */
  private grabSlot(): () => void {
    this.held += 1;
    const token = this.nextToken++;
    this.holdSince.set(token, Date.now());
    return this.releaseOnce(token);
  }

  /** Give a build slot back, and hand it to the next in line. */
  private releaseOnce(token: number): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (this.holdSince.has(token)) this.holdSince.delete(token);
      this.held = Math.max(0, this.held - 1);
      const next = this.waiting.shift();
      if (next) next();
    };
  }

  /**
   * The watchdog's move: take back any slot held longer than the bound.
   *
   * It snapshots the expired holders first, then releases them one by one.
   * A holder that just released normally is not double-counted, and a woken
   * waiter that grabs the freed slot is safe to hand off while the sweep
   * runs, because the snapshot was taken before any of it.
   */
  private sweepHolds(): void {
    const deadline = Date.now() - this.slotMaxHoldMs;
    const expired = [...this.holdSince.entries()]
      .filter(([, since]) => since <= deadline)
      .map(([token]) => token);

    for (const token of expired) {
      // A normal release in the same instant already dropped this slot:
      // only act on the ones still actually held.
      if (!this.holdSince.has(token)) continue;

      this.holdSince.delete(token);
      this.held = Math.max(0, this.held - 1);
      this.forceReleased += 1;
      this.logger.error(
        `[queue] A build slot was held for over ` +
          `${Math.round(this.slotMaxHoldMs / 60_000)} minutes and was ` +
          `force-released (hung-build backstop, #${this.forceReleased}). ` +
          `The line moves on; the lane's lease watchdog settles the stalled build.`,
      );
      const next = this.waiting.shift();
      if (next) next();
    }
  }
}
