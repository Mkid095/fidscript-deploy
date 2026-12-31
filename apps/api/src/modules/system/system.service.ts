import { Injectable, Logger, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { execFile } from 'child_process';
import { PrismaService } from '@/prisma/prisma.service';
import { DeploymentTeardownService } from '@/modules/deployments/services/deployment-teardown.service';
import { ConfigService } from '@nestjs/config';

/**
 * One docker call without blocking the event loop. The sync execFileSync
 * froze the whole API for up to 15s per call (and minutes, over the
 * per-container inspect loop) while the daemon was slow — on a
 * CPU-starved host that wedged every in-flight request, including the
 * API's own health probe, which is what drove the watchdog's restart loop.
 * Callback form (not promisify) so a test mock of execFile behaves
 * identically to the real one.
 */
function dockerRun(args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('docker', args, { timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024 }, (err, stdout) =>
      err ? reject(err) : resolve(stdout.toString()),
    );
  });
}

/**
 * What the machine is running, and what each of them is using.
 *
 * The numbers come from the Docker daemon itself — the same source the
 * deployment engine uses — so the console shows what is true rather than
 * what a collector on the host happened to scrape.
 */

export interface ContainerStat {
  name: string;
  image: string;
  status: string;
  /** A share of a core, as a percentage. */
  cpuPercent: number;
  /** The memory it is holding, in bytes. */
  memoryBytes: number;
  /** A share of the memory it is allowed, as a percentage. */
  memoryPercent: number;
  /** The network it carried, in bytes. */
  networkBytes: number;
  /**
   * The disk its own (writable) layer is holding, in bytes — the space this
   * container itself has written, not the shared image behind it.
   */
  diskBytes: number;
  /** The daemon's health verdict: healthy / unhealthy / starting / none (no healthcheck). */
  health: 'healthy' | 'unhealthy' | 'starting' | 'none';
  /** How many times the daemon restarted it since it was created. */
  restarts: number;
  /** Whether the last stop was an out-of-memory kill. */
  oomKilled: boolean;
  /** Whether it is up right now. */
  running: boolean;
  /** The last time the process started, as the daemon records it. */
  startedAt: string;
  /** True when the container is in a state the operator should look at. */
  faulty: boolean;
}

export interface SiteTraffic {
  /** The host the request came for. */
  site: string;
  /** How many requests it carried. */
  requests: number;
  /** How many of them did not succeed. */
  errors: number;
}

export interface DiskState {
  /** The bytes used on the machine's own filesystem. */
  used: number;
  /** The bytes it has. */
  total: number;
}

export interface SystemState {
  containers: ContainerStat[];
  disk: DiskState;
  /** When the numbers were read. */
  at: string;
}

// 30s — the dashboard polls this; a shorter TTL re-enumerated the docker
// daemon on every poll, which is the expensive part on a constrained host.
const CACHE_MS = 30_000;

@Injectable()
export class SystemService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SystemService.name);
  private cached: { state: SystemState; at: number } | null = null;
  private watchdogTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private prisma: PrismaService,
    private teardown: DeploymentTeardownService,
    private config: ConfigService,
  ) {}

  /**
   * The watchdog that keeps the platform fault-free: every few minutes it
   * reads the whole fleet and restarts anything that is down or failing
   * its healthcheck. Disabled with CONTAINER_WATCHDOG=0; the interval is
   * CONTAINER_WATCHDOG_INTERVAL_MINUTES (default 5). A restart is the only
   * safe self-heal for a wedged running process, and the per-container
   * cooldown keeps a broken image from turning into a restart loop.
   */
  onModuleInit() {
    if (this.config?.get('CONTAINER_WATCHDOG') === '0') {
      this.logger.log('Container watchdog disabled (CONTAINER_WATCHDOG=0)');
      return;
    }
    const intervalMs =
      (Number(this.config?.get('CONTAINER_WATCHDOG_INTERVAL_MINUTES')) || 5) * 60_000;
    // First pass settles in after the app's own containers are up.
    setTimeout(() => {
      this.runWatchdog().catch((err) => {
        this.logger.warn(`Watchdog pass failed: ${err instanceof Error ? err.message : String(err)}`);
      });
    }, 90_000);
    this.watchdogTimer = setInterval(() => {
      this.runWatchdog().catch((err) => {
        this.logger.warn(`Watchdog pass failed: ${err instanceof Error ? err.message : String(err)}`);
      });
    }, intervalMs);
    this.logger.log(`Container watchdog scheduled (every ${intervalMs / 60_000}min)`);
  }

  onModuleDestroy() {
    if (this.watchdogTimer) clearInterval(this.watchdogTimer);
  }

  /**
   * The deletion cleanups that are not finished: a failed one (and what
   * failed), or one still running past its stall window. This is the
   * operator's queue for "a project was deleted but its surface did not
   * come down", and a press to retry is one call away.
   */
  async deletionTasks(): Promise<
    Array<{
      projectId: string;
      projectSlug: string | null;
      state: string;
      lastError: string | null;
      attempts: number;
      updatedAt: string;
    }>
  > {
    const staleBefore = new Date(Date.now() - 30 * 60 * 1000);
    const tasks = await this.prisma.projectDeletionTask.findMany({
      where: {
        OR: [
          { state: 'CLEANUP_FAILED' },
          { state: 'IN_PROGRESS', updatedAt: { lt: staleBefore } },
        ],
      },
      include: { project: { select: { slug: true } } },
      orderBy: { updatedAt: 'desc' },
    });
    return tasks.map((t) => ({
      projectId: t.projectId,
      projectSlug: t.project?.slug ?? null,
      state: t.state,
      lastError: t.lastError,
      attempts: t.attempts,
      updatedAt: t.updatedAt.toISOString(),
    }));
  }

  /** Re-run the cleanup for a failed task. Idempotent — the finished steps are recorded. */
  async retryDeletion(projectId: string): Promise<void> {
    await this.teardown.retry(projectId);
  }

  /**
   * The containers, with what they are using.
   *
   * `docker stats` samples twice, so it takes a moment — the answer is
   * held for a few seconds, because a page that asks twice does not need
   * the machine to be asked twice.
   */

  /**
   * Restart one container by name — the operator's "fix it" button.
   *
   * A restart is the only safe self-heal for a wedged-but-running process:
   * it clears in-memory state (stale file descriptors, RST-banned sockets,
   * a dead subprocess pool) without losing anything on disk. The name is
   * validated against the daemon's own list, so a typo or a vanished
   * container is refused, not passed to a shell.
   */
  async restart(name: string): Promise<{ ok: boolean; error?: string }> {
    const safe = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(name) ? name : '';
    if (!safe) return { ok: false, error: 'Not a valid container name.' };
    try {
      const exists = (
        await dockerRun(['inspect', '-f', '{{.Name}}', safe], 5_000)
      ).trim();
      if (!exists) return { ok: false, error: `No container named ${safe}.` };
      await dockerRun(['restart', safe], 30_000);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  }

  /**
   * The last lines a container has said — the operator's way to read WHY
   * it is failing before restarting it. Bounded: 40 lines, so a chatty
   * daemon never swallows the request.
   */
  async logs(name: string, tail = 40): Promise<{ ok: boolean; lines: string[]; error?: string }> {
    const safe = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(name) ? name : '';
    if (!safe) return { ok: false, lines: [], error: 'Not a valid container name.' };
    try {
      const out = await dockerRun(['logs', '--tail', String(tail), safe], 10_000);
      return { ok: true, lines: out.split('\n').filter((l) => l.trim()).slice(-40) };
    } catch (err) {
      return { ok: false, lines: [], error: (err as Error).message };
    }
  }

  /**
   * One pass of the container watchdog: every container the platform owns
   * (the infra fleet, and each project's deployment) is read; a container
   * that is not running, or whose healthcheck says unhealthy, is restarted
   * — once per pass, and not again for the same container within a
   * cooldown window, so a genuinely broken image does not turn into a
   * restart loop the daemon itself would ban on. The verdict of each pass
   * is logged, so the operator can observe what the watcher did and when.
   */
  async runWatchdog(): Promise<{ checked: number; restarted: string[]; skipped: string[] }> {
    const checked: string[] = [];
    const restarted: string[] = [];
    const skipped: string[] = [];
    const now = Date.now();
    for (const c of (await this.read()).filter((x) => x.faulty)) {
      checked.push(c.name);
      const key = c.name;
      const last = this.watchCooldown.get(key) ?? 0;
      if (now - last < this.WATCHDOG_COOLDOWN_MS) {
        skipped.push(c.name);
        continue;
      }
      const res = await this.restart(c.name);
      if (res.ok) {
        this.watchCooldown.set(key, now);
        restarted.push(c.name);
        this.logger.log(`Watchdog restarted ${c.name} (health=${c.health}, restarts=${c.restarts})`);
      } else {
        this.logger.warn(`Watchdog could not restart ${c.name}: ${res.error}`);
        skipped.push(c.name);
      }
    }
    if (checked.length > 0) {
      this.logger.log(
        `Watchdog pass: checked=${checked.length} restarted=${restarted.length} skipped=${skipped.length}`,
      );
    }
    return { checked: checked.length, restarted, skipped };
  }

  private watchCooldown = new Map<string, number>();
  private readonly WATCHDOG_COOLDOWN_MS = 5 * 60_000;

  /**
   * The traffic each site carried.
   *
   * It is counted from the edge's own access log — the requests that
   * reached the platform, and which host they came for. That is the answer
   * to "how much traffic is this site getting".
   */
  async traffic(since = '1h'): Promise<SiteTraffic[]> {
    const counts = new Map<string, SiteTraffic>();

    try {
      const output = await dockerRun(
        ['logs', '--since', since, '--tail', '50000', 'fidscript_traefik'],
        20_000,
      );

      for (const line of output.split('\n')) {
        if (!line.trim().startsWith('{')) continue;
        try {
          const entry = JSON.parse(line) as {
            RequestHost?: string;
            DownstreamStatus?: number;
          };
          const site = entry.RequestHost;
          if (!site) continue;

          const current = counts.get(site) ?? { site, requests: 0, errors: 0 };
          current.requests += 1;
          if ((entry.DownstreamStatus ?? 0) >= 400) current.errors += 1;
          counts.set(site, current);
        } catch {
          // A line that is not JSON is not a request.
        }
      }
    } catch (err) {
      this.logger.warn(`Could not read the access log: ${(err as Error).message}`);
    }

    return [...counts.values()].sort((a, b) => b.requests - a.requests);
  }

  async state(): Promise<SystemState> {
    if (this.cached && Date.now() - this.cached.at < CACHE_MS) {
      return this.cached.state;
    }

    const [containers, disk] = await Promise.all([this.read(), this.readDisk()]);
    const state: SystemState = {
      containers,
      disk,
      at: new Date().toISOString(),
    };
    this.cached = { state, at: Date.now() };
    return state;
  }

  /**
   * The machine's own filesystem.
   *
   * The API container's root is the machine's root, so `df` here is the
   * machine's disk — which is what the operator is asking about.
   */
  private async readDisk(): Promise<DiskState> {
    try {
      const out = await new Promise<string>((resolve, reject) => {
        execFile('df', ['-B1', '/'], { timeout: 5000 }, (err, stdout) =>
          err ? reject(err) : resolve(stdout.toString()),
        );
      });
      const columns = out.split('\n')[1]?.trim().split(/\s+/) ?? [];
      const total = Number(columns[1] ?? 0);
      const used = Number(columns[2] ?? 0);
      return { used, total };
    } catch {
      return { used: 0, total: 0 };
    }
  }

  private async read(): Promise<ContainerStat[]> {
    let stats: Map<string, { cpu: string; memory: string; memoryPercent: string; net: string }>;

    try {
      const output = await dockerRun(['stats', '--no-stream', '--format', '{{json .}}'], 20_000);

      stats = new Map(
        output
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line) as Record<string, string>)
          .map((entry) => [
            entry.Name,
            {
              cpu: entry.CPUPerc,
              memory: entry.MemUsage,
              memoryPercent: entry.MemPerc,
              net: entry.NetIO,
            },
          ]),
      );
    } catch (err) {
      this.logger.warn(`Could not read the container stats: ${(err as Error).message}`);
      stats = new Map();
    }

    // The health verdict, restart count and OOM flag are not in `docker ps`
    // — they are the daemon's own record of each container's state. One
    // inspect for the whole fleet in a single call: the sync version ran one
    // execFileSync per container, and that serial loop was the minutes of
    // blocked event loop that wedged the health probe.
    const state = new Map<string, {
      health: 'healthy' | 'unhealthy' | 'starting' | 'none';
      restarts: number;
      oomKilled: boolean;
      running: boolean;
      startedAt: string;
    }>();
    try {
      const names = (await dockerRun(['ps', '-a', '--format', '{{.Names}}'], 15_000))
        .split('\n')
        .filter(Boolean);
      if (names.length > 0) {
        const fmt = [
          '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}',
          '{{.RestartCount}}',
          '{{.State.OOMKilled}}',
          '{{.State.Running}}',
          '{{.State.StartedAt}}',
        ].join('|');
        // One call, one line of "a|b|c|d|e" per container, in the same
        // order the names were passed. Any container that vanished makes
        // the whole call fail — degrading to the all-defaults map, the
        // same state the per-container catch produced for that one.
        const out = await dockerRun(['inspect', '-f', fmt, ...names], 15_000);
        const lines = out.split('\n').filter(Boolean);
        for (let i = 0; i < names.length; i++) {
          const fields = (lines[i] ?? '').split('|');
          if (fields.length < 5) continue; // a vanished container
          state.set(names[i], {
            health: (fields[0] as 'healthy' | 'unhealthy' | 'starting' | 'none') ?? 'none',
            restarts: Number(fields[1] ?? 0),
            oomKilled: fields[2] === 'true',
            running: fields[3] === 'true',
            startedAt: fields[4] ?? '',
          });
        }
      }
    } catch (err) {
      this.logger.warn(`Could not read the container states: ${(err as Error).message}`);
    }

    try {
      const output = await dockerRun(['ps', '-s', '--format', '{{json .}}'], 15_000);

      return output
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, string>)
        .map((entry) => {
          const stat = stats.get(entry.Names);
          const st = state.get(entry.Names);
          const statusLower = entry.Status?.toLowerCase() ?? '';
          // Faulty: the operator must not have to find these. Not running,
          // a failed healthcheck, an OOM kill, or the daemon restarting it
          // more than twice since it was created.
          const faulty =
            !st?.running ||
            st?.health === 'unhealthy' ||
            st?.oomKilled === true ||
            (st?.restarts ?? 0) >= 3 ||
            /exited|dead|restarting/.test(statusLower);
          return {
            name: entry.Names,
            image: entry.Image,
            status: entry.Status,
            cpuPercent: percent(stat?.cpu),
            memoryBytes: bytes(stat?.memory),
            memoryPercent: percent(stat?.memoryPercent),
            networkBytes: bytes(stat?.net),
            // "-s" adds the Size column: "135kB (virtual 1.07GB)" — the first
            // number is this container's own writable layer.
            diskBytes: writableBytes(entry.Size),
            health: st?.health ?? 'none',
            restarts: st?.restarts ?? 0,
            oomKilled: st?.oomKilled ?? false,
            running: st?.running ?? false,
            startedAt: st?.startedAt ?? '',
            faulty,
          };
        })
        .sort((a, b) => Number(b.faulty) - Number(a.faulty) || b.memoryBytes - a.memoryBytes);
    } catch (err) {
      this.logger.warn(`Could not read the containers: ${(err as Error).message}`);
      return [];
    }
  }
}

/** "12.34%" → 12.34 */
function percent(value?: string): number {
  if (!value) return 0;
  const parsed = Number.parseFloat(value.replace('%', ''));
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * The `docker ps -s` Size column — "135kB (virtual 1.07GB)" — read as the
 * first number: the container's own writable layer. The "(virtual …)" part
 * is the shared image behind it, not space this container holds.
 *
 * Docker's `ps` sizes use decimal units (kB, MB, GB), unlike the binary
 * units `docker stats` reports for memory.
 */
function writableBytes(value?: string): number {
  if (!value) return 0;
  const match = value.match(/^([\d.]+)\s*([A-Za-z]+)/);
  if (!match) return 0;
  const parsed = Number.parseFloat(match[1]);
  const units: Record<string, number> = {
    B: 1,
    kB: 1000,
    KB: 1000,
    MB: 1000 ** 2,
    GB: 1000 ** 3,
    TB: 1000 ** 4,
    KiB: 1024,
    MiB: 1024 ** 2,
    GiB: 1024 ** 3,
    TiB: 1024 ** 4,
  };
  return Number.isFinite(parsed) ? parsed * (units[match[2]] ?? 1) : 0;
}

/**
 * "1.234GiB / 7.7GiB" → the bytes of the first part.
 *
 * The units Docker writes are the ones it uses: B, KiB, MiB, GiB.
 */
function bytes(value?: string): number {
  if (!value) return 0;
  // "685.7MiB / 7.9GiB" — the amount and the unit are not separated by a
  // space, so the shape is read rather than split.
  const match = value.split('/')[0].trim().match(/^([\d.]+)\s*([A-Za-z]+)/);
  if (!match) return 0;

  const parsed = Number.parseFloat(match[1]);
  const unit = match[2];
  if (!Number.isFinite(parsed)) return 0;

  const units: Record<string, number> = {
    B: 1,
    KB: 1000,
    MB: 1000 ** 2,
    GB: 1000 ** 3,
    TB: 1000 ** 4,
    KiB: 1024,
    MiB: 1024 ** 2,
    GiB: 1024 ** 3,
    TiB: 1024 ** 4,
  };

  return parsed * (units[unit ?? 'B'] ?? 1);
}
