import { RegistryGcService } from './registry-gc.service';
import { ImageRegistryService } from './image-registry.service';
import { BuildConcurrencyService } from './build-concurrency.service';

interface RegistryMock {
  isAvailable: jest.Mock;
  catalog: jest.Mock;
  listTags: jest.Mock;
  reclaimStale: jest.Mock;
}

/**
 * The registry's retention rule, as the GC leans on it: the registry holds
 * exactly the active set the platform keeps locally — the newest build per
 * app plus the rollback window — and nothing older. Stale builds are
 * reclaimed from the registry's storage; the reclaim takes the registry down
 * for a moment, so it only runs when a build is not mid-push.
 */
describe('registry build retention', () => {
  const REPO = 'fidscript/soostori-e1f845c4';
  function makeRegistry(): RegistryMock {
    return {
      isAvailable: jest.fn().mockResolvedValue(true),
      catalog: jest.fn().mockResolvedValue([REPO]),
      listTags: jest.fn().mockResolvedValue(['old1', 'old2', 'current']),
      reclaimStale: jest.fn().mockResolvedValue(true),
    };
  }
  function makeQueue(active: number) {
    return { activeCount: active, waitingCount: 0 } as unknown as BuildConcurrencyService;
  }
  function makeService(registry: RegistryMock, queue: BuildConcurrencyService, retention = 'on') {
    const config = {
      get: jest.fn((key: string) => (key === 'REGISTRY_BUILD_RETENTION' ? retention : undefined)),
    };
    return new RegistryGcService(registry as unknown as ImageRegistryService, queue, config as never);
  }

  it('reclaims every build the platform no longer keeps, and spares the active one', async () => {
    const registry = makeRegistry();
    const service = makeService(registry, makeQueue(0));
    const result = await service.reclaimStaleBuilds(new Set([`${REPO}:current`]));

    // The two stale tags are reclaimed; the active one is not passed to it.
    expect(registry.reclaimStale).toHaveBeenCalledWith(
      [
        { repo: REPO, tag: 'old1' },
        { repo: REPO, tag: 'old2' },
      ],
      expect.any(Function),
    );
    expect(result.deletedTags).toBe(2);
    // Nothing is building, so the reclaim (and its blob GC) runs now.
    expect(result.blobsGced).toBe(true);
  });

  it('defers the storage reclaim while a build is in flight (never cut a push)', async () => {
    const registry = makeRegistry();
    const service = makeService(registry, makeQueue(1)); // a build is running
    const result = await service.reclaimStaleBuilds(new Set([`${REPO}:current`]));

    // The stale set is still reported, but the downtime step waits.
    expect(result.deletedTags).toBe(2);
    expect(registry.reclaimStale).not.toHaveBeenCalled();
    expect(result.blobsGced).toBe(false);
  });

  it('skips everything when there is no registry (local-only platform)', async () => {
    const registry = makeRegistry();
    registry.isAvailable.mockResolvedValue(false);
    const service = makeService(registry, makeQueue(0));
    const result = await service.reclaimStaleBuilds(new Set([`${REPO}:current`]));

    expect(result.skipped).toBe(true);
    expect(registry.catalog).not.toHaveBeenCalled();
    expect(registry.reclaimStale).not.toHaveBeenCalled();
  });

  it('is a no-op when the registry already matches the active set', async () => {
    const registry = makeRegistry();
    registry.listTags.mockResolvedValue(['current']); // nothing stale
    const service = makeService(registry, makeQueue(0));
    const result = await service.reclaimStaleBuilds(new Set([`${REPO}:current`]));

    expect(result.deletedTags).toBe(0);
    expect(registry.reclaimStale).not.toHaveBeenCalled(); // nothing freed, no downtime
    expect(result.blobsGced).toBe(false);
  });

  it('can be switched off with REGISTRY_BUILD_RETENTION=off', async () => {
    const registry = makeRegistry();
    const service = makeService(registry, makeQueue(0), 'off');
    const result = await service.reclaimStaleBuilds(new Set());

    expect(result.skipped).toBe(true);
    expect(registry.catalog).not.toHaveBeenCalled();
  });

  it('survives a catalog failure (reports nothing to clean, does not throw)', async () => {
    const registry = makeRegistry();
    registry.catalog.mockRejectedValue(new Error('HTTP 503'));
    const service = makeService(registry, makeQueue(0));
    const result = await service.reclaimStaleBuilds(new Set());

    expect(result.skipped).toBe(false);
    expect(result.deletedTags).toBe(0);
    expect(registry.reclaimStale).not.toHaveBeenCalled();
  });
});
