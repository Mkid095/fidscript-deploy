import { Injectable, Logger } from '@nestjs/common';
import * as os from 'os';
import { ConfigService } from '@nestjs/config';
import { ShellRunnerService } from './shell-runner.service';

/**
 * BuildGovernorService — resource caps for the build lane.
 *
 * A `docker build` has no per-build cgroup limits today: on a small host the
 * build takes every core, and the platform API and the customer apps starve
 * for its duration (the 2026-12-28 incident class: two concurrent builds
 * drove load to ~40 on a 4-core box and every deploy call timed out).
 *
 * The governor caps the ACTIVE build's BuildKit container(s) live, via
 * `docker update --cpus/--memory` — which is a runtime cgroup change, not a
 * daemon config change, so it needs no buildkitd restart and touches nothing
 * else. It re-applies the cap every 30s for the life of the build (BuildKit
 * spins a fresh step container per Dockerfile stage), and releases it when
 * the build ends.
 *
 * Everything here is async (ShellRunnerService = detached spawn), so a slow
 * docker CLI call can never wedge the event loop — the rule that the 2026-12-28
 * space-guard wedge broke, and must not be broken again.
 *
 * Env (host .env / api.env):
 *   BUILD_CPU_CAP    — CPU cap for a build (cores, float). Default: half the
 *                      host's cores, minimum 1.
 *   BUILD_MEM_CAP_MB — memory cap for a build in MB. Default: 4096.
 *   0 or 'off' disables the corresponding cap.
 */
@Injectable()
export class BuildGovernorService {
  private readonly logger = new Logger(BuildGovernorService.name);

  private capCpus = 0;
  private capMemMb = 0;
  private reapplier: NodeJS.Timeout | null = null;
  private target: string | null = null;

  constructor(
    private shell: ShellRunnerService,
    private config: ConfigService,
  ) {
    const cores = os.cpus().length || 2;
    const cpuCapRaw = this.config.get<string>('BUILD_CPU_CAP');
    const memCapRaw = this.config.get<string>('BUILD_MEM_CAP_MB');
    this.capCpus =
      cpuCapRaw === undefined || cpuCapRaw === ''
        ? Math.max(1, cores / 2)
        : cpuCapRaw === 'off' || Number(cpuCapRaw) === 0
          ? 0
          : Number(cpuCapRaw);
    this.capMemMb =
      memCapRaw === undefined || memCapRaw === ''
        ? 4096
        : memCapRaw === 'off' || Number(memCapRaw) === 0
          ? 0
          : Number(memCapRaw);
  }

  /**
   * Start capping the build that is about to run. Finds the BuildKit build
   * container(s) and applies the caps; keeps re-applying for 30s at a time.
   * Safe to call when no build container exists yet — the re-apply loop
   * picks it up as it appears.
   */
  async activate(): Promise<void> {
    if (this.capCpus === 0 && this.capMemMb === 0) {
      this.logger.log('[governor] build caps disabled (BUILD_CPU_CAP/BUILD_MEM_CAP_MB = off)');
      return;
    }
    this.reapplyOnce().catch((err) =>
      this.logger.warn(`[governor] initial cap apply failed: ${err instanceof Error ? err.message : err}`),
    );
    this.reapplier = setInterval(() => {
      this.reapplyOnce().catch(() => {
        /* a failed pass is retried next interval; the cap is best-effort */
      });
    }, 30_000);
    this.logger.log(
      `[governor] capping active builds: cpus=${this.capCpus || 'off'} mem=${this.capMemMb || 'off'}MB`,
    );
  }

  /** Stop capping: clear the caps on any build container we touched. */
  async deactivate(): Promise<void> {
    if (this.reapplier) {
      clearInterval(this.reapplier);
      this.reapplier = null;
    }
    if (this.target) {
      await this.shell
        .runStreaming(`docker update --cpus 0 --memory 0 ${this.target} 2>/dev/null || true`, () => {}, {
          timeout: 30_000,
        })
        .catch(() => undefined);
      this.target = null;
      this.logger.log('[governor] build caps released');
    }
  }

  /** Find the live BuildKit build container and (re)apply the caps to it. */
  private async reapplyOnce(): Promise<void> {
    // BuildKit build containers are named `buildx_build_*` (buildx path) or
    // `buildkit_*`-style by the daemon (classic `docker build` with
    // DOCKER_BUILDKIT=1, which the shell runner sets). Filter both so the
    // cap lands whichever naming the driver uses.
    const out = await this.shell.runStreaming(
      `docker ps --filter name=buildx_build_ --filter name=buildkit_ --filter status=running --format '{{.Names}}'`,
      () => {},
      { timeout: 30_000 },
    );
    const containers = out
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    for (const name of containers) {
      const args: string[] = [];
      if (this.capCpus > 0) args.push(`--cpus ${this.capCpus}`);
      if (this.capMemMb > 0) args.push(`--memory ${this.capMemMb}m`);
      if (args.length === 0) continue;
      this.target = name;
      await this.shell
        .runStreaming(`docker update ${args.join(' ')} ${name} 2>/dev/null`, () => {}, {
          timeout: 30_000,
        })
        .catch((err) =>
          this.logger.warn(`[governor] cap on ${name} failed: ${err instanceof Error ? err.message : err}`),
        );
    }
  }
}
