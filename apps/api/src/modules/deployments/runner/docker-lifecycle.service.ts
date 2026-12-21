import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { execSync } from 'child_process';

/**
 * DockerLifecycleService — low-level Docker container + image operations.
 *
 * All exec calls use a 60s timeout and pipe stdio (no TTY hang).
 */
@Injectable()
export class DockerLifecycleService implements OnModuleDestroy {
  private readonly logger = new Logger(DockerLifecycleService.name);
  private readonly APP_NETWORK = 'fidscript-app';

  constructor(private readonly config: ConfigService) {}

  /** Remove a container (force, including volumes). */
  async teardown(containerName: string): Promise<void> {
    try { this.exec(`docker rm -f ${containerName}`); } catch { /* already gone */ }
  }

  /** Remove a Docker image by tag. Safe to call if already removed. */
  async removeImage(imageTag: string): Promise<void> {
    try {
      this.exec(`docker rmi ${imageTag} 2>/dev/null || true`);
      this.logger.log(`Removed image ${imageTag}`);
    } catch { /* ignore — image may be referenced by another container */ }
  }

  /**
   * Remove every image under a tag prefix — a purged project's whole
   * `fidscript/<slug>/*` line. Force, because a leftover container may
   * still reference one; the teardown that ran at delete time already
   * took the containers down.
   */
  async removeImagesByPrefix(prefix: string): Promise<void> {
    try {
      const ids = this.exec(
        `docker images -q --filter "reference=${prefix}:*" 2>/dev/null || true`,
      ).trim();
      for (const id of ids.split('\n').map(s => s.trim()).filter(Boolean)) {
        this.exec(`docker rmi -f ${id} 2>/dev/null || true`);
      }
      this.logger.log(`Removed images under ${prefix}:*`);
    } catch { /* nothing to remove */ }
  }

  async restart(containerName: string): Promise<void> {
    this.exec(`docker restart ${containerName}`);
  }

  /**
   * Start a stopped container — the blue-green fast rollback's move: the
   * drained predecessor was `docker stop`ped, not removed, so bringing it
   * back is a start, not a re-run. `--restart unless-stopped` keeps a
   * daemon restart from ever resurrecting it on its own.
   */
  async start(containerName: string): Promise<void> {
    this.exec(`docker start ${containerName}`);
  }

  async stop(containerName: string, timeoutSeconds?: number): Promise<void> {
    // Stopping is a desired state, not an event: when the container is
    // already gone (torn down, crashed without restart, deleted project),
    // the desired state is achieved and the stop is a no-op, not an error.
    // The caller marks the deployment stopped either way — that is the
    // truth about the record.
    const status = this.exec(
      `docker inspect -f '{{.State.Status}}' ${containerName} 2>/dev/null || echo missing`,
    ).trim();
    if (status === 'missing') {
      this.logger.log(`Stop ${containerName}: no such container — already stopped`);
      return;
    }
    // `docker stop` on an exited container is a harmless no-op.
    if (timeoutSeconds) {
      // A drain stop may legitimately outlast the default 60 s exec cap:
      // the cap is on the command's wait, and the drain is the point.
      this.execWithTimeout(
        `docker stop -t ${timeoutSeconds} ${containerName}`,
        Math.max(60_000, timeoutSeconds * 1000 + 15_000),
      );
    } else {
      this.exec(`docker stop ${containerName}`);
    }
  }

  /**
   * Blue-green drain: stop the predecessor gracefully — in-flight
   * connections get `timeoutSeconds` to finish, then the container is
   * stopped but NEVER removed by anything except the explicit sweep.
   *
   * Note: the container CANNOT be tagged with a label after creation —
   * `docker update` has no `--label` flag, and labels are fixed at
   * `docker run`. What the sweepers can read is the DB: the deployment
   * row's `retiredAt` is the retirement record, and the GC's blanket
   * prune is given an `until` that covers every still-retained
   * predecessor (see retentionWindows()). Inside the window, a rollback
   * is `docker start`, not a rebuild.
   */
  async drain(containerName: string, timeoutSeconds: number): Promise<void> {
    await this.stop(containerName, timeoutSeconds);
  }

  /**
   * Remove the containers of deployments whose rollback window has
   * actually expired — the GC's explicit pass over the drained
   * predecessors. Plain `docker rm` (they are stopped; -f is the
   * idempotent no-op guard against a race with a rollback that is
   * starting them).
   */
  async removeRetired(containerNames: string[]): Promise<number> {
    let removed = 0;
    for (const name of containerNames) {
      try {
        this.exec(`docker rm -f ${name} 2>/dev/null || true`);
        removed++;
      } catch { /* already gone */ }
    }
    if (removed > 0) this.logger.log(`GC: removed ${removed} expired retired container(s)`);
    return removed;
  }

  ensureNetwork(): void {
    try {
      this.exec(`docker network create ${this.APP_NETWORK} 2>/dev/null || true`);
      this.exec(`docker network connect ${this.APP_NETWORK} fidscript_traefik 2>/dev/null || true`);
    } catch { /* ignore */ }
  }

  /**
   * Garbage-collect old deployment images and build cache.
   * Called periodically by DeploymentGcService.
   *
   * Strategy:
   *  1. Remove images with the `fidscript/` prefix that are NOT referenced
   *     by any running container (keeps the active deployment's image).
   *  2. Prune dangling images (untagged layers from failed builds).
   *  3. Prune BuildKit cache older than the retention window.
   *  4. Prune stopped containers older than `untilMinutes` (orphans from
   *     failed deploys). The caller passes an `until` that also covers
   *     every still-retained blue-green predecessor, so a rolled-back
   *     version is not swept out from under its own rollback window.
   */
  gc(keepImages: string[] = [], pruneBuildCache = true, untilMinutes = 60): { imagesFreed: number; cacheFreedMB: number } {
    let imagesFreed = 0;
    let cacheFreedMB = 0;

    // 1. Remove unreferenced fidscript/* images (keep the active ones)
    try {
      const allImages = this.exec(
        `docker images --filter "reference=fidscript/*" --format "{{.Repository}}:{{.Tag}}" 2>/dev/null`,
      ).trim();
      if (allImages) {
        const images = allImages.split('\n').map(s => s.trim()).filter(Boolean);
        for (const img of images) {
          if (keepImages.includes(img)) continue;
          // Check if any running container uses this image
          const inUse = this.exec(
            `docker ps --filter "ancestor=${img}" --format "{{.ID}}" 2>/dev/null`,
          ).trim();
          if (!inUse) {
            try {
              this.exec(`docker rmi ${img} 2>/dev/null`);
              imagesFreed++;
            } catch { /* image may have dependent layers */ }
          }
        }
      }
    } catch (e) {
      this.logger.warn(`GC image sweep failed: ${e instanceof Error ? e.message : String(e)}`);
    }

    // 2. Prune dangling images
    try {
      this.execWithTimeout(`docker image prune -f 2>/dev/null || true`, 120_000);
    } catch { /* ignore */ }

    // 3. Prune BuildKit cache, capped: keep up to BUILDX_CACHE_MAX_USED_GB
    //    (default 4G) of the most-recently-used records so the next build
    //    still gets its layer cache. On a containerd-backed host the daemon
    //    marks the live-referenced part of the cache 0B reclaimable, so a
    //    plain `--all` sweeps nothing anyway; capping by max-used-space is
    //    what actually evicts the oldest records, and it can never take a
    //    running site down — worst case, the next build re-runs some steps.
    if (pruneBuildCache) {
      try {
        const before = this.getBuildCacheSizeMB();
        const capGib = Number(this.config.get('BUILDX_CACHE_MAX_USED_GB') ?? 4) || 4;
        // Use a 5-minute timeout for cache pruning (can be slow with 25+ GB)
        this.execWithTimeout(
          `docker buildx prune -f --max-used-space ${capGib}G 2>/dev/null || true`,
          300_000,
        );
        const after = this.getBuildCacheSizeMB();
        cacheFreedMB = Math.max(0, before - after);
      } catch (e) {
        this.logger.warn(`GC build cache prune failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    }

    // 4. Prune stopped deployment orphans older than `untilMinutes`.
    //
    // The label filter is the safety rule: every app deployment container
    // is created with `fidscript.deployment=true` (docker-build-args.service
    // tags it in buildRunArgs), and nothing the platform itself runs —
    // NATS, Stalwart, Grafana, ... — ever carries that label. So a stopped
    // infra container is left alone; only dead app deployments are swept.
    // A plain `container prune` without the filter is what took
    // NATS/Stalwart/Loki down during a daemon restart.
    //
    // `until` is the blue-green protection: a drained predecessor cannot
    // be tagged after creation (docker update has no --label flag), so the
    // blanket sweep keeps every stopped deployment container younger than
    // the oldest STILL-RETAINED retirement — the GC's explicit pass
    // (removeRetired) is the only thing that ever takes one.
    try {
      this.execWithTimeout(
        `docker container prune -f --filter "until=${untilMinutes}m" --filter "label=fidscript.deployment" 2>/dev/null || true`,
        60_000,
      );
    } catch { /* ignore */ }

    if (imagesFreed > 0 || cacheFreedMB > 0) {
      this.logger.log(`GC: freed ${imagesFreed} image(s), ${cacheFreedMB}MB build cache`);
    }
    return { imagesFreed, cacheFreedMB };
  }

  /** Get the current BuildKit cache size in MB (approximate). */
  private getBuildCacheSizeMB(): number {
    try {
      const output = this.exec(`docker buildx du --format "{{.Size}}" 2>/dev/null || echo "0"`);
      // Parse total from buildx du output — it prints per-record sizes
      // Fall back to docker system df for a rough estimate
      const dfOutput = this.exec(`docker system df --format "{{.Type}} {{.Size}}" 2>/dev/null`);
      const buildLine = dfOutput.split('\n').find(l => l.includes('Build Cache'));
      if (buildLine) {
        const sizeStr = buildLine.split(/\s+/).pop() || '0';
        return this.parseSizeToMB(sizeStr);
      }
    } catch { /* ignore */ }
    return 0;
  }

  private parseSizeToMB(s: string): number {
    const num = parseFloat(s);
    if (s.includes('GB')) return Math.round(num * 1024);
    if (s.includes('MB')) return Math.round(num);
    if (s.includes('kB') || s.includes('KB')) return Math.round(num / 1024);
    return Math.round(num / (1024 * 1024));
  }

  private exec(cmd: string): string {
    return this.execWithTimeout(cmd, 60_000);
  }

  /** Execute a command with a custom timeout (for long-running GC operations). */
  private execWithTimeout(cmd: string, timeoutMs: number): string {
    try {
      return execSync(cmd, { timeout: timeoutMs, stdio: 'pipe' } as any).toString();
    } catch (err) {
      const e = err as { message?: string; stderr?: Buffer | string };
      const msg = typeof e.stderr === 'string' ? e.stderr : e.stderr?.toString() || e.message || String(err);
      throw new Error(msg);
    }
  }

  OnModuleDestroy() {
    // No-op — stateless service
  }

  onModuleDestroy() {
    // Required by interface, no-op
  }
}

