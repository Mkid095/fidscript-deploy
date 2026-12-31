import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { exec, execFile } from 'child_process';
import { InstantClientService } from './instant-client.service';
import { EventService } from '@/modules/events/event.service';

/**
 * The state of the Instant data plane, read live.
 *
 * The data plane is where an application's data lives, and when it flaps —
 * a container restart, a bad deploy, a dead dependency — the apps that
 * ride on it fail in ways that look like their own bugs ("sign-in returns
 * 500", "the session is corrupt"). The question an operator actually has
 * is: **is the data plane up, and if it dropped, when did it drop?**
 *
 * This service answers both, by reading the machine instead of assuming:
 *
 * - a live probe of the data plane's own `/health` endpoint,
 * - the container's own state (is it running, how many times has it
 *   restarted, when did the current one start),
 * - the flap record: every transition between up and down is noted, so
 *   "it was down 10:05–10:14" is a fact the platform can say, not a
 *   reconstruction from symptoms.
 */

export interface InstantDataPlaneHealth {
  /** up — the probe answered; down — it did not; not-configured — the
   *  platform has no data plane to probe. */
  status: 'up' | 'down' | 'not-configured';
  /** How long the probe took, when it answered. */
  latencyMs?: number;
  /** The public host an application points at — the thing to curl. */
  publicApiHost: string;
  /** The container that carries the data plane, when the machine can say. */
  container?: {
    name: string;
    running: boolean;
    health: string | null;
    restarts: number;
    startedAt: string | null;
  };
  /** The most recent down→up or up→down transition, when there has been
   *  one since the platform itself started. */
  lastFlapAt: string | null;
  /** When the flap record began — older flaps are the container's own
   *  restart count, not this reader's memory. */
  observingSince: string;
  /** When this was read. */
  checkedAt: string;
}

const DATA_PLANE_CONTAINER = 'self-hosting-server-1';

@Injectable()
export class InstantHealthService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(InstantHealthService.name);
  /** How often the data plane is re-probed so the flap record stays
   *  current between reads. A flap that lands between two operator reads
   *  would otherwise be invisible. */
  private readonly PROBE_INTERVAL_MS = 60_000;
  private timer: ReturnType<typeof setInterval> | null = null;

  /** The flap record. In memory: the platform's view of what the data
   *  plane has been doing SINCE IT STARTED. A container restart before the
   *  platform booted is still on the record — its restart count is. */
  private downSince: string | null = null;
  private lastFlapAt: string | null = null;
  private observingSince = new Date().toISOString();
  private lastProbe: { at: string; ok: boolean } | null = null;
  /** The last time the bounded auto-restart fired — the cooldown keeps a
   *  broken data plane from turning into a restart loop. */
  private lastRestartAt = 0;
  /** How many probes have run — the "watchdog is alive" heartbeat logs
   *  once every 30 of them, so a healthy data plane leaves a paper trail
   *  instead of total silence. */
  private probeCount = 0;

  constructor(
    private client: InstantClientService,
    private config: ConfigService,
    private events: EventService,
  ) {}

  /** Whether the data plane's own auto-restart is on (env-toggleable, R10). */
  private get autoRestartEnabled(): boolean {
    return this.config?.get('INSTANT_DATA_PLANE_AUTO_RESTART') !== '0';
  }

  private restartCooldownMs(): number {
    return (Number(this.config?.get('INSTANT_DATA_PLANE_RESTART_COOLDOWN_MIN')) || 5) * 60_000;
  }

  onModuleInit() {
    // Prime the flap record on boot, then keep it honest on an interval —
    // so a read answers from the last 60 seconds, not from whenever the
    // operator happened to ask.
    //
    // Log the watchdog's own existence at boot: a data plane that stays UP
    // never emits a down/up event, so without this line an operator who
    // greps the log cannot tell "watching, all quiet" from "not watching".
    const apiHost = this.client.apiHost;
    this.logger.log(
      `Instant data-plane watchdog active: probing ${apiHost ?? '(no data plane configured)'} every ${this.PROBE_INTERVAL_MS / 1000}s; auto-restart ${this.autoRestartEnabled ? 'ON' : 'OFF'} (cooldown ${Math.round(this.restartCooldownMs() / 60_000)}m, container ${DATA_PLANE_CONTAINER})`,
    );
    void this.probe().catch(() => undefined);
    this.timer = setInterval(
      () => void this.probe().catch(() => undefined),
      this.PROBE_INTERVAL_MS,
    );
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /**
   * Read the data plane right now: probe it, read the container, and keep
   * the flap record honest.
   */
  async probe(): Promise<InstantDataPlaneHealth> {
    const apiHost = this.client.apiHost;
    if (!apiHost) {
      return {
        status: 'not-configured',
        publicApiHost: this.client.publicApiHost,
        lastFlapAt: this.lastFlapAt,
        observingSince: this.observingSince,
        checkedAt: new Date().toISOString(),
      };
    }

    // 1. The data plane's own /health endpoint — the fastest true answer.
    //    A 400 from /dash/me means "the server is answering", which is up.
    let ok = false;
    let latencyMs: number | undefined;
    const started = Date.now();
    try {
      const response = await fetch(`${apiHost}/health`, {
        signal: AbortSignal.timeout(5_000),
      });
      ok = response.status < 500;
      latencyMs = Date.now() - started;
    } catch {
      ok = false;
    }

    // 2. What the machine says about the container that carries it.
    const container = await this.containerState();

    // 3. The flap record: a transition is what an operator means by "it
    //    dropped and came back".
    const now = new Date().toISOString();
    if (!ok && this.downSince === null) {
      this.downSince = now;
      this.lastFlapAt = now;
      this.logger.warn(
        `The Instant data plane is down (probe ${apiHost}/health failed at ${now})`,
      );
      // Alert the operators: a durable, system-scoped event (no project), so
      // a monitoring channel can page on it and the record is not lost in a log.
      this.events.emit('instant.data_plane_down', null, {
        publicApiHost: apiHost,
        downSince: now,
        container,
      }, { actorType: 'system', resourceType: 'instant_data_plane', resourceId: DATA_PLANE_CONTAINER });
    } else if (!ok && this.downSince !== null) {
      // Still down on a consecutive probe — a persistent hang, not a blip.
      // This is the case the container watchdog cannot see (a running container
      // that no longer answers HTTP), so it is where recovery actually happens.
      void this.maybeAutoRestart(container);
    } else if (ok && this.downSince !== null) {
      this.lastFlapAt = this.downSince;
      this.downSince = null;
      this.logger.log(
        `The Instant data plane is back up — it was down since ${this.lastFlapAt}`,
      );
      this.events.emit('instant.data_plane_up', null, {
        publicApiHost: apiHost,
        recoveredFrom: this.lastFlapAt,
      }, { actorType: 'system', resourceType: 'instant_data_plane', resourceId: DATA_PLANE_CONTAINER });
    }
    this.lastProbe = { at: now, ok };

    // The "the watchdog is alive" heartbeat: on a healthy data plane no
    // down/up event ever fires, so one line per 30 minutes is the
    // evidence that something is watching — and which way it is looking.
    this.probeCount += 1;
    if (this.probeCount % 30 === 0) {
      this.logger.log(
        `Instant data-plane watchdog: probe ${ok ? 'up' : 'down'}${latencyMs != null ? ` (${latencyMs}ms)` : ''} — still watching ${apiHost}`,
      );
    }

    const status: InstantDataPlaneHealth['status'] = ok
      ? 'up'
      : 'down';

    return {
      status,
      latencyMs,
      publicApiHost: this.client.publicApiHost,
      container,
      lastFlapAt: this.lastFlapAt,
      observingSince: this.observingSince,
      checkedAt: now,
    };
  }

  /**
   * The bounded auto-restart (R10). Restart the data plane's container when it
   * is persistently down — but only when auto-restart is enabled, the cooldown
   * has elapsed, and the container is one the machine actually reports. A
   * restart is the only safe self-heal for a wedged-but-running process, and
   * the cooldown keeps a genuinely broken data plane from turning into a
   * restart loop the daemon would ban on. Disabled with
   * INSTANT_DATA_PLANE_AUTO_RESTART=0; the cooldown is
   * INSTANT_DATA_PLANE_RESTART_COOLDOWN_MIN (default 5).
   */
  private async maybeAutoRestart(container?: { name: string; running: boolean; restarts: number }): Promise<void> {
    // A persistent down is where the operator looks hardest, and a silent
    // skip is the one answer that reads as "the watchdog is broken". Say
    // why a restart did not happen, every time it is withheld.
    if (!this.autoRestartEnabled) {
      this.logger.warn(
        'Instant data plane still down — auto-restart is OFF (INSTANT_DATA_PLANE_AUTO_RESTART=0); it will not restart itself',
      );
      return;
    }
    if (!container) {
      this.logger.warn(
        'Instant data plane still down — the container is not visible to this machine, so it will not be restarted',
      );
      return;
    }
    const plane = container; // non-undefined (guarded above); a const so the closure keeps the narrowing
    const now = Date.now();
    if (now - this.lastRestartAt < this.restartCooldownMs()) {
      const waitMin = Math.ceil((this.lastRestartAt + this.restartCooldownMs() - now) / 60_000);
      this.logger.warn(
        `Instant data plane still down — next restart not sooner than ~${waitMin}m (cooldown after the last one)`,
      );
      return;
    }
    const restarted = await new Promise<boolean>((resolve) => {
      execFile('docker', ['restart', plane.name], { timeout: 30_000 }, (err) => {
        resolve(!err);
      });
    });
    if (restarted) {
      this.lastRestartAt = now;
      this.logger.warn(
        `Auto-restarted the Instant data plane (${container.name}) after a persistent health failure`,
      );
      this.events.emit('instant.data_plane_restarted', null, {
        container: container.name,
        restarts: container.restarts,
        at: new Date(now).toISOString(),
      }, { actorType: 'system', resourceType: 'instant_data_plane', resourceId: container.name });
    } else {
      this.logger.error(
        `Could not auto-restart the Instant data plane (${container.name})`,
      );
    }
  }

  /**
   * The container that carries the data plane, by the machine's own
   * record. When the API cannot read Docker at all, the field is absent
   * rather than guessed at.
   */
  private containerState(): Promise<
    | {
        name: string;
        running: boolean;
        health: string | null;
        restarts: number;
        startedAt: string | null;
      }
    | undefined
  > {
    // Callback-based: a blocking execSync here would stall the event loop on
    // every 60s probe when the docker daemon is slow.
    return new Promise((resolve) => {
      exec(
        `docker inspect ${DATA_PLANE_CONTAINER} --format '{{.State.Status}}|{{.State.Health.Status}}|{{.State.RestartCount}}|{{.State.StartedAt}}'`,
        { timeout: 5_000 },
        (err, stdout) => {
          if (err) {
            resolve(undefined);
            return;
          }
          const [status, health, restarts, startedAt] = stdout
            .toString()
            .trim()
            .split('|');
          resolve({
            name: DATA_PLANE_CONTAINER,
            running: status === 'running',
            health: health === '<nil>' ? null : health,
            restarts: Number(restarts) || 0,
            startedAt: startedAt || null,
          });
        },
      );
    });
  }
}
