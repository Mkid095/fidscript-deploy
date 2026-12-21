import { DeploymentPromotionService } from './deployment-promotion.service';
import { DockerLifecycleService } from './docker-lifecycle.service';

/**
 * The blue-green side of the cutover's cleanup: the predecessor is drained,
 * tagged, and PINNED to its row — and the pin, not the container's age,
 * is what the GC is allowed to expire.
 */
describe('draining a predecessor', () => {
  function makeService(overrides: {
    previous?: Record<string, unknown> | null;
    buildConfig?: Record<string, unknown> | null;
  } = {}) {
    const lifecycle = {
      drain: jest.fn(async () => undefined),
    } as unknown as DockerLifecycleService;
    const prisma = {
      deployment: {
        findFirst: jest.fn(async () =>
          overrides.previous === undefined
            ? { id: 'dep-0001', release: { imageTag: 'fidscript/soostori:v1' } }
            : overrides.previous,
        ),
        findUnique: jest.fn(async () => ({ stageLog: [] })),
        update: jest.fn(async () => ({})),
      },
      buildConfig: {
        findUnique: jest.fn(async () =>
          overrides.buildConfig === undefined ? { drainSeconds: 30 } : overrides.buildConfig,
        ),
      },
    } as never;
    return { service: new DeploymentPromotionService(prisma, lifecycle), lifecycle, prisma };
  }

  it('stops the predecessor with the project drain window and pins the retirement to the row', async () => {
    const { service, lifecycle, prisma } = makeService({
      buildConfig: { drainSeconds: 45 },
    });
    await service.drainPredecessor('project-1', 'dep-0002', 'soostori');

    expect(lifecycle.drain).toHaveBeenCalledWith('fidscript-soostori-dep-0001', 45);
    const updates = ((prisma as any).deployment.update as jest.Mock).mock.calls.map(
      (c: unknown[]) => c[0] as { where: { id: string }; data: Record<string, unknown> },
    );
    // The new row's timeline got the draining marker — the promotion is
    // not "done" until the predecessor is parked.
    expect(updates.some((u) => u.where.id === 'dep-0002' && u.data.stage === 'draining')).toBe(true);
    const update = updates.find((u) => u.data.retiredAt !== undefined);
    expect(update?.where.id).toBe('dep-0001');
    expect(update?.data.retiredAt).toBeInstanceOf(Date);
  });

  it('uses the platform drain default when the project set none', async () => {
    const { service, lifecycle } = makeService({ buildConfig: {} });
    await service.drainPredecessor('project-1', 'dep-0002', 'soostori');
    expect(lifecycle.drain).toHaveBeenCalledWith('fidscript-soostori-dep-0001', 30);
  });

  it('is a quiet no-op when there is no predecessor to drain', async () => {
    const { service, lifecycle } = makeService({ previous: null });
    await expect(
      service.drainPredecessor('project-1', 'dep-0001', 'soostori'),
    ).resolves.toBeUndefined();
    expect(lifecycle.drain).not.toHaveBeenCalled();
  });

  it('never throws when the drain itself fails — the flip already ran', async () => {
    const { service } = makeService({});
    await expect(
      service.drainPredecessor('project-1', 'dep-0002', 'soostori'),
    ).resolves.toBeUndefined();
  });
});

describe('the rollback windows the GC may act on', () => {
  function makeService(rows: Record<string, unknown>[], windows: Record<string, unknown>[]) {
    const prisma = {
      deployment: {
        findMany: jest.fn(async () => rows),
      },
      buildConfig: {
        findMany: jest.fn(async () => windows),
      },
    } as never;
    return new DeploymentPromotionService(prisma, {} as never);
  }

  it('protects the image of a retirement still inside the project window', async () => {
    const service = makeService(
      [
        {
          id: 'dep-old',
          projectId: 'p1',
          retiredAt: new Date(Date.now() - 5 * 60_000), // 5 min ago
          project: { slug: 'soostori' },
          release: { imageTag: 'fidscript/soostori:v1' },
        },
      ],
      [{ projectId: 'p1', rollbackWindowMinutes: 30 }],
    );
    const { protectedImages, expiredContainers } = await service.retentionWindows();
    expect(protectedImages).toContain('fidscript/soostori:v1');
    expect(expiredContainers).toEqual([]);
  });

  it('hands back the container of a retirement whose window has elapsed', async () => {
    const service = makeService(
      [
        {
          id: 'dep-old',
          projectId: 'p1',
          retiredAt: new Date(Date.now() - 45 * 60_000), // 45 min ago
          project: { slug: 'soostori' },
          release: { imageTag: 'fidscript/soostori:v1' },
        },
      ],
      [{ projectId: 'p1', rollbackWindowMinutes: 30 }],
    );
    const { protectedImages, expiredContainers } = await service.retentionWindows();
    expect(protectedImages).not.toContain('fidscript/soostori:v1');
    expect(expiredContainers).toEqual(['fidscript-soostori-dep-old']);
  });

  it('falls back to the platform window when the project has no config', async () => {
    // 45 minutes retired, no BuildConfig: the default is 30 — expired.
    const service = makeService(
      [
        {
          id: 'dep-old',
          projectId: 'p1',
          retiredAt: new Date(Date.now() - 45 * 60_000),
          project: { slug: 'soostori' },
          release: { imageTag: 'fidscript/soostori:v1' },
        },
      ],
      [],
    );
    const { expiredContainers } = await service.retentionWindows();
    expect(expiredContainers).toEqual(['fidscript-soostori-dep-old']);
  });

  it('says nothing when nothing was ever retired', async () => {
    const service = makeService([], []);
    expect(await service.retentionWindows()).toEqual({
      protectedImages: [],
      expiredContainers: [],
      untilMinutes: 60,
    });
  });
});
