import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { readFileSync } from 'fs';
import os from 'os';
import { PrismaService } from '@/prisma/prisma.service';

/**
 * DeploymentResourceGuardService — the host's own veto on a deployment's
 * build.
 *
 * The build is the heaviest moment a deployment puts on the host: the
 * candidate container's double-run is only the blue-green shape of it, and
 * even a plain recreate pays for the build's own memory peak. On a small
 * VPS that peak can tip the box into swap or an OOM storm that takes the
 * API down with it — and a build that dies mid-flight orphans the
 * customer's domain on a dead deployment. The guard reads the host's real
 * headroom (free memory + free swap) and load, and, when a build would
 * push the host past its envelope, it says so: 'wait' holds the
 * deployment in the queue for the next tick (the host recovers, it
 * retries on its own), 'fail' records the deployment as failed and names
 * the pressure, so a person sees the reason instead of a silent hold.
 *
 * What it measures, and why it is trusted:
 *  - headroom from /proc/meminfo — MemAvailable plus SwapFree, the
 *    host's number, not the container's cgroup view, so the guard sees
 *    the machine it is protecting, and a box riding its swap counts as
 *    having no headroom;
 *  - load average against the core count — a host that is already busy
 *    with two builds and a promotion is not the place to start a third
 *    heavy thing.
 */
@Injectable()
export class DeploymentResourceGuardService {
  private readonly logger = new Logger(DeploymentResourceGuardService.name);

  constructor(
    private prisma: PrismaService,
    private config: ConfigService,
  ) {}

  /**
   * The verdict for starting a deployment's build on a host that already
   * runs the platform's app fleet. `mode` (read by the caller) decides
   * what a "no" does: 'wait' holds, 'fail' fails. The guard never
   * guesses — when it cannot read the host, it lets the deployment through
   * (an unreadable host is not a full host).
   *
   * The need is planned for the BUILD, not the runtime ceiling: a build
   * peaks far above the container's `memoryLimitMb` (a Next.js build for a
   * 512 MB app runs multi-gigabyte), and that peak is the moment a small
   * VPS tips into swap and the exporter OOMs. The floor is
   * `DEPLOY_BUILD_PEAK_MB` (default 2048), so the guard's need is the
   * larger of the two. Headroom is free memory AND free swap — a box that
   * is 100 % in swap has no headroom at all, and the old free-memory-only
   * reading missed exactly that (the 05:54 soostori build of 2026-12-14
   * ran into a full 4 GB swap and died at image export).
   */
  async evaluate(opts: {
    memoryLimitMb?: number | null;
    cpuLimitMillicpu?: number | null;
  }): Promise<{ ok: boolean; reason?: string; freeMemMb: number; needMb: number }> {
    const buildPeakMb = this.clamp(
      Number(this.config.get('DEPLOY_BUILD_PEAK_MB')) || 2048,
      512,
      8192,
    );
    const limitMb =
      typeof opts.memoryLimitMb === 'number' && Number.isFinite(opts.memoryLimitMb)
        ? Math.round(opts.memoryLimitMb)
        : 0;
    const needMb = this.clamp(Math.max(limitMb, buildPeakMb), 512, 8192);

    const { freeMemMb, swapFreeMb } = this.hostHeadroomMb();
    const headroomMb = freeMemMb + swapFreeMb;
    const marginMb = Number(this.config.get('DEPLOY_RESOURCE_MARGIN_MB')) || 512;

    const memOk = headroomMb >= needMb + marginMb;

    // Load: a busy host is not a host to double up on. The ceiling is a
    // multiple of the core count, so the same guard scales with the box.
    const cores = os.cpus().length || 1;
    const loadCeiling = Number(this.config.get('DEPLOY_RESOURCE_LOAD_CEILING')) || cores * 1.5;
    const load1 = os.loadavg()[0] || 0;
    const loadOk = load1 <= loadCeiling;

    const ok = memOk && loadOk;
    if (ok) return { ok: true, freeMemMb: headroomMb, needMb };

    const parts: string[] = [];
    if (!memOk)
      parts.push(
        `host headroom ${headroomMb}MB (free ${freeMemMb} + swap ${swapFreeMb}) is below the ${needMb}MB needed + ${marginMb}MB margin`,
      );
    if (!loadOk)
      parts.push(`host load ${load1.toFixed(2)} is above the ${loadCeiling.toFixed(2)} ceiling`);
    this.logger.log(`[resource-guard] host is under pressure: ${parts.join('; ')}`);
    return {
      ok: false,
      reason: parts.join('; '),
      freeMemMb: headroomMb,
      needMb,
    };
  }

  /**
   * The host's available memory, in MB, from /proc/meminfo — MemAvailable
   * plus SwapFree. Inside the API container this reads the host kernel's
   * numbers (meminfo is not cgroup-namespaced by default), which is
   * exactly the figure the guard must plan against. Unreadable memory
   * means the guard cannot see a shortage, so it reports infinity and
   * never blocks; a host without swap simply adds zero.
   */
  private hostHeadroomMb(): { freeMemMb: number; swapFreeMb: number } {
    try {
      const meminfo = readFileSync('/proc/meminfo', 'utf8');
      const kb = (label: string) => {
        const line = meminfo.split('\n').find((l) => l.startsWith(label));
        return line ? Number(line.split(/\s+/)[1]) : NaN;
      };
      const memKb = kb('MemAvailable');
      const swapKb = kb('SwapFree');
      return {
        freeMemMb: Number.isFinite(memKb) ? Math.floor(memKb / 1024) : Number.MAX_SAFE_INTEGER,
        swapFreeMb: Number.isFinite(swapKb) ? Math.floor(swapKb / 1024) : 0,
      };
    } catch {
      return { freeMemMb: Number.MAX_SAFE_INTEGER, swapFreeMb: 0 };
    }
  }

  private clamp(value: number | null | undefined, fallback: number, max: number): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
    return Math.min(Math.max(Math.round(value), 1), max);
  }
}
