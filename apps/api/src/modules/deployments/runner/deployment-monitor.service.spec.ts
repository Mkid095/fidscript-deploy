import { DeploymentMonitorService } from './deployment-monitor.service';

/**
 * The watch window: a version that survives its window is recorded and left
 * alone; one that breaks inside it is rolled back — the fast path when the
 * drained predecessor is still around, the stored image otherwise.
 */
describe('the blue-green watch window', () => {
  function makeEnv(overrides: {
    cfg?: Record<string, unknown> | null;
    predecessor?: Record<string, unknown> | null;
    overview?: Record<string, unknown>;
    inspection?: string;
    completedAgoMs?: number;
  } = {}) {
    const now = Date.now();
    const deployment = {
      id: 'dep-new',
      projectId: 'p1',
      status: 'SUCCESS',
      createdAt: new Date(now - 120_000),
      completedAt: new Date(now - (overrides.completedAgoMs ?? 60_000)), // promoted a minute ago
      release: { commitSha: 'abc' },
      project: { id: 'p1', type: 'BACKEND', slug: 'soostori', lastDeployedCommit: 'abc' },
    };
    const predecessor =
      overrides.predecessor === null
        ? null
        : {
            id: 'dep-old',
            projectId: 'p1',
            status: 'SUCCESS',
            createdAt: new Date(now - 3_600_000),
            retiredAt: overrides.predecessor === undefined ? new Date(now - 60_000) : null,
            release: { commitSha: 'old' },
          };
    const prisma = {
      deployment: {
        findUnique: jest.fn(async () => deployment),
        findFirst: jest.fn(async () => predecessor),
        update: jest.fn(async () => ({})),
        findMany: jest.fn(async () => []),
      },
      buildConfig: {
        findUnique: jest.fn(async () => overrides.cfg ?? { strategy: 'blue_green', autoRollback: true }),
        findMany: jest.fn(async () => []),
      },
      domain: { updateMany: jest.fn(async () => ({ count: 1 })) },
      project: { update: jest.fn(async () => ({})) },
    };
    const cmd = {
      exec: jest.fn((c: string) => {
        if (c.includes('.RestartCount')) return overrides.inspection ?? '0 false';
        if (c.includes('curl -sk')) return '200';
        if (c.includes('docker inspect')) return 'exited';
        return '';
      }),
      // A drained predecessor is stopped (fast path available); anything
      // else is assumed running, so no fast path.
      containerRunning: jest.fn(() => (predecessor?.retiredAt ? false : true)),
    };
    const lifecycle = {
      start: jest.fn(async () => undefined),
      stop: jest.fn(async () => undefined),
    };
    const observability = {
      requestsOverview: jest.fn(async () =>
        overrides.overview ?? { total: 0, byStatus: {}, byMethod: {}, avgMs: 0, p95Ms: 0, topRoutes: [], recentFailures: [], hosts: [] },
      ),
    };
    const routes = { sync: jest.fn(async () => undefined) };
    const rollback = {
      rollbackToPreviousImage: jest.fn(async () => undefined),
    };
    const eventService = { emit: jest.fn(async () => undefined) };
    const hostnames = { defaultHost: jest.fn((slug: string) => `${slug}.fidscript.com`) };
    const service = new DeploymentMonitorService(
      prisma as never, eventService as never, observability as never, routes as never,
      rollback as never, cmd as never, lifecycle as never, hostnames as never,
    );
    return { service, prisma, cmd, lifecycle, observability, rollback, deployment };
  }

  const tick = (s: DeploymentMonitorService, id: string) =>
    (s as unknown as { tick: (id: string) => Promise<void> }).tick(id);

  it('records the survival of a version that stayed clean through its window', async () => {
    // Promoted 700s ago; the default window is 600s — elapsed, clean.
    const { service, prisma } = makeEnv({ completedAgoMs: 700_000 });
    await tick(service, 'dep-new');
    expect(prisma.deployment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'dep-new' },
        data: expect.objectContaining({ stage: 'verified' }),
      }),
    );
  });

  it('rolls back the FAST way when the 5xx share breaks and the predecessor is retained', async () => {
    const { service, lifecycle, prisma, rollback } = makeEnv({
      overview: { total: 200, byStatus: { '5xx': 80 }, byMethod: {}, avgMs: 0, p95Ms: 0, topRoutes: [], recentFailures: [], hosts: [] },
    });
    await tick(service, 'dep-new');
    expect(lifecycle.start).toHaveBeenCalled(); // the drained predecessor comes back
    expect(rollback.rollbackToPreviousImage).not.toHaveBeenCalled(); // fast path, no image re-run
    expect(prisma.domain.updateMany).toHaveBeenCalledWith(
      { where: { projectId: 'p1', deploymentId: { not: 'dep-old' } }, data: { deploymentId: 'dep-old' } },
    );
    expect(prisma.deployment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'dep-new' },
        data: expect.objectContaining({ status: 'FAILED' }),
      }),
    );
  });

  it('rolls back through the STORED IMAGE when the fast path is unavailable', async () => {
    const { service, rollback, prisma } = makeEnv({
      predecessor: {}, // retiredAt null: never drained, no fast path
      overview: { total: 200, byStatus: { '5xx': 80 }, byMethod: {}, avgMs: 0, p95Ms: 0, topRoutes: [], recentFailures: [], hosts: [] },
    });
    await tick(service, 'dep-new');
    expect(rollback.rollbackToPreviousImage).toHaveBeenCalledWith('dep-new', '', 'dep-old');
    expect(prisma.domain.updateMany).not.toHaveBeenCalled(); // the image redeploy owns the names
  });

  it('does nothing when the project chose to watch without acting', async () => {
    const { service, lifecycle, rollback, prisma } = makeEnv({
      cfg: { strategy: 'blue_green', autoRollback: false },
      overview: { total: 200, byStatus: { '5xx': 80 }, byMethod: {}, avgMs: 0, p95Ms: 0, topRoutes: [], recentFailures: [], hosts: [] },
    });
    await tick(service, 'dep-new');
    expect(lifecycle.start).not.toHaveBeenCalled();
    expect(rollback.rollbackToPreviousImage).not.toHaveBeenCalled();
    expect(prisma.domain.updateMany).not.toHaveBeenCalled();
  });

  it('needs a minimum sample count before a 5xx verdict may fire', async () => {
    const { service, lifecycle, rollback } = makeEnv({
      // 80% 5xx, but only 5 requests — under the default minimum of 20.
      overview: { total: 5, byStatus: { '5xx': 4 }, byMethod: {}, avgMs: 0, p95Ms: 0, topRoutes: [], recentFailures: [], hosts: [] },
    });
    await tick(service, 'dep-new');
    expect(lifecycle.start).not.toHaveBeenCalled();
    expect(rollback.rollbackToPreviousImage).not.toHaveBeenCalled();
  });
});
