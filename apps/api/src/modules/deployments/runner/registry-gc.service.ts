import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ImageRegistryService } from './image-registry.service';
import { BuildConcurrencyService } from './build-concurrency.service';

/**
 * RegistryGcService — keeps the durability registry from accumulating forever.
 *
 * Every deployment pushes its built image to the registry so it survives a
 * daemon prune. That push is one-way and nothing ever cleaned it up, so the
 * registry grew one stale build per deploy, per app — the exact "old builds
 * we don't need" pile-up that eventually fills the disk and slows the box.
 *
 * The rule this enforces: **the registry holds exactly the set of images the
 * platform keeps locally, and nothing older.** `DeploymentGcService` already
 * works out that active set (the newest successful build per project plus the
 * blue-green rollback window); this service hands the registry back to match
 * it, then reclaims the now-orphaned layer blobs so the space is actually
 * freed — not just untagged.
 *
 * It is deliberately conservative:
 *  - Tag deletion is the registry's own HTTP API (online, no downtime).
 *  - The one step with downtime (the offline blob GC) only runs when no
 *    build is in flight, so it can never cut a push in half, and only after
 *    something was actually deleted, so a healthy steady-state run touches
 *    the registry not at all.
 */
@Injectable()
export class RegistryGcService {
  private readonly logger = new Logger(RegistryGcService.name);

  constructor(
    private registry: ImageRegistryService,
    private buildQueue: BuildConcurrencyService,
    private config: ConfigService,
  ) {}

  /**
   * Drop every registry tag that is not in `keep`, and reclaim the freed
   * blobs. `keep` is the set of local image tags the platform is holding
   * (the active deployment + the rollback window) — the registry mirrors it.
   *
   * @returns what happened, for the GC log and the dashboard.
   */
  async reclaimStaleBuilds(
    keep: ReadonlySet<string>,
  ): Promise<{ skipped: boolean; deletedTags: number; blobsGced: boolean }> {
    const enabled = this.config.get<string>('REGISTRY_BUILD_RETENTION', 'on').trim().toLowerCase();
    if (enabled === 'off' || enabled === 'false' || enabled === '0') {
      return { skipped: true, deletedTags: 0, blobsGced: false };
    }

    if (!(await this.registryReachable())) {
      this.logger.log('[registry-gc] No registry is installed — nothing to keep in check.');
      return { skipped: true, deletedTags: 0, blobsGced: false };
    }

    // Collect every tag the registry holds that the platform no longer keeps
    // locally — those are the stale builds. Enumeration is the registry's own
    // (read-only) API, so it is safe to do while the registry is up.
    const stalePairs: Array<{ repo: string; tag: string }> = [];
    for (const repo of await this.safeCatalog()) {
      for (const tag of await this.safeTags(repo)) {
        if (keep.has(`${repo}:${tag}`)) continue; // the platform is still using it
        stalePairs.push({ repo, tag });
      }
    }

    // Nothing stale: the registry already mirrors the active set. No downtime.
    if (stalePairs.length === 0) {
      this.logger.log('[registry-gc] Registry already matches the active set — nothing to remove.');
      return { skipped: false, deletedTags: 0, blobsGced: false };
    }

    this.logger.log(`[registry-gc] ${stalePairs.length} stale registry build(s) not kept locally:` +
      ` ${stalePairs.map((p) => `${p.repo}:${p.tag}`).join(', ')}`);

    // Freeing their space rewrites the registry's storage, which requires the
    // registry to be down for a few seconds (stop → drop tags → GC → start).
    // That stop cycle only runs when no build is pushing to the registry, so
    // a push is never cut in half.
    let blobsGced = false;
    if (this.buildQueue.activeCount === 0) {
      blobsGced = await this.registry.reclaimStale(stalePairs, (line) =>
        this.logger.log(`[registry-gc] ${line}`),
      );
      this.logger.log(
        blobsGced
          ? `[registry-gc] Reclaimed ${stalePairs.length} stale build(s) and their layer blobs.`
          : '[registry-gc] Stale builds listed but the storage reclaim did not complete — retry next pass.',
      );
    } else {
      this.logger.log(
        `[registry-gc] ${stalePairs.length} stale build(s) found but a build is in flight — ` +
          `reclaim deferred to the next pass.`,
      );
    }

    return { skipped: false, deletedTags: stalePairs.length, blobsGced };
  }

  /**
   * Is the registry actually there? The registry's fast 2-second probe can
   * miss under this host's chronic load even when the registry is up — and a
   * false "absent" would silently skip the retention that keeps the disk
   * from filling. A registry that is up stays up, so probe a few times
   * before concluding there is none.
   */
  private async registryReachable(): Promise<boolean> {
    for (let attempt = 0; attempt < 3; attempt++) {
      if (await this.registry.isAvailable()) return true;
      if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    return false;
  }

  private async safeCatalog(): Promise<string[]> {
    try {
      return await this.registry.catalog();
    } catch (err) {
      this.logger.warn(
        `[registry-gc] Could not list the registry catalog: ${err instanceof Error ? err.message : String(err)}`,
      );
      return [];
    }
  }

  private async safeTags(repo: string): Promise<string[]> {
    try {
      return await this.registry.listTags(repo);
    } catch (err) {
      this.logger.warn(
        `[registry-gc] Could not list tags for ${repo}: ${err instanceof Error ? err.message : String(err)}`,
      );
      return [];
    }
  }
}
