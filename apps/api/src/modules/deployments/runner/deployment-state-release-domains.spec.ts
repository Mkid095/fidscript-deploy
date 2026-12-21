import { DeploymentStateService } from './deployment-state.service';

/**
 * The hostname hand-back on a non-success settle.
 *
 * An attached domain points at the deployment that OWNS it — and it is
 * re-pointed at the new deployment at creation time, so a cutover can move
 * the names atomically on success. Every terminal state that is NOT
 * success (failed build, cancelled cutover, superseded queue row) must give
 * the names back to the surviving version, or the routes renderer — which
 * publishes a custom domain's router only for the domains linked to the
 * newest success — leaves that domain unrouted. This is the property that
 * orphaned soostori.co.ke on 2026-12-14: a build failed with the domain
 * still pointing at the dead deployment, and the custom domain's router
 * disappeared from the file provider.
 */
describe('a settlement without production gives the hostnames back', () => {
  function makeEnv(overrides: {
    ownedDomain?: boolean;
    survivor?: Record<string, unknown> | null;
    prismaFails?: boolean;
  } = {}) {
    const prisma: any = {
      domain: {
        findFirst: jest.fn(async () =>
          overrides.ownedDomain ? { id: 'domain-1' } : null,
        ),
        updateMany: jest.fn(async () => ({ count: 1 })),
      },
      deployment: {
        findFirst: jest.fn(async () =>
          overrides.survivor === undefined ? { id: 'deployment-old' } : overrides.survivor,
        ),
      },
    };
    if (overrides.prismaFails) {
      prisma.domain.findFirst = jest.fn(async () => {
        throw new Error('database is down');
      });
    }
    const routes = { sync: jest.fn(async () => undefined) };
    const service = new DeploymentStateService(
      {} as never, // eventService
      prisma as never,
      {} as never, // buildRunner
      { decrypt: jest.fn((v: string) => v) } as never,
      { getProvider: jest.fn(() => ({})) } as never,
      routes as never,
      {} as never,
      { getCloneCredentials: jest.fn(async () => null) } as never,
      { acquire: jest.fn(() => jest.fn()) } as never,
      { environmentFor: jest.fn(async () => null) } as never,
      { enqueue: jest.fn(async () => undefined) } as never,
      { containerRunning: jest.fn(() => false), probeOnce: jest.fn() } as never,
      { defaultHost: jest.fn((slug: string) => `${slug}.fidscript.com`) } as never,
      { candidateGates: jest.fn() } as never,
      { drainPredecessor: jest.fn(async () => undefined) } as never,
      { arm: jest.fn(), reArm: jest.fn(async () => undefined) } as never,
      { evaluate: jest.fn(async () => ({ ok: true })) } as never,
    { decryptedPool: jest.fn(async () => []), poolKeys: jest.fn(async () => []) } as never,
    );
    return { service, prisma, routes };
  }

  it('re-links the hostnames to the newest surviving success and republishes the routers', async () => {
    const { service, prisma, routes } = makeEnv({ ownedDomain: true });
    await service.releaseDomainOwnership('deployment-dead', 'project-1');
    expect(prisma.domain.updateMany).toHaveBeenCalledWith({
      where: { projectId: 'project-1', deploymentId: 'deployment-dead' },
      data: { deploymentId: 'deployment-old' },
    });
    expect(routes.sync).toHaveBeenCalled();
  });

  it('unlinks when no surviving success exists at all', async () => {
    const { service, prisma } = makeEnv({ ownedDomain: true, survivor: null });
    await service.releaseDomainOwnership('deployment-dead', 'project-1');
    expect(prisma.domain.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { deploymentId: null } }),
    );
  });

  it('is a quiet no-op when the deployment owns no hostnames', async () => {
    const { service, prisma, routes } = makeEnv({ ownedDomain: false });
    await service.releaseDomainOwnership('deployment-dead', 'project-1');
    expect(prisma.domain.updateMany).not.toHaveBeenCalled();
    expect(routes.sync).not.toHaveBeenCalled();
  });

  it('never throws — a failure report must not fail over the repair it triggers', async () => {
    const { service, routes } = makeEnv({ prismaFails: true });
    await expect(
      service.releaseDomainOwnership('deployment-dead', 'project-1'),
    ).resolves.toBeUndefined();
    expect(routes.sync).not.toHaveBeenCalled();
  });
});

/**
 * The 2026-12-14 05:54 incident, as a regression: a build fails with a
 * customer domain still pointed at the dead deployment. The failure record
 * must hand the hostnames back to the surviving version and republish the
 * routers — otherwise the domain's router disappears from the file
 * provider and the edge serves its default 404 for the customer's name
 * while the internal host keeps working.
 */
describe('a failed build with attached hostnames', () => {
  function makeService() {
    const prisma: any = {
      deployment: {
        update: jest.fn(async () => ({})),
        // recordStage reads the timeline; the release-log lookup wants a
        // null releaseId so that block is skipped.
        findUnique: jest.fn(async () => ({ stageLog: [] })),
        findFirst: jest.fn(async () => ({ id: 'deployment-old' })), // the survivor
        findMany: jest.fn(async () => []),
      },
      release: { findUnique: jest.fn(async () => null) },
      domain: {
        findFirst: jest.fn(async () => ({ id: 'domain-1' })),
        updateMany: jest.fn(async () => ({ count: 1 })),
      },
      projectSettings: {
        findUnique: jest.fn(async () => null), // no lane, nothing to resume
        updateMany: jest.fn(async () => ({ count: 0 })),
      },
    };
    const eventService = { on: jest.fn(), emit: jest.fn(async () => undefined) };
    const routes = { sync: jest.fn(async () => undefined) };
    const service = new DeploymentStateService(
      eventService as never,
      prisma as never,
      {} as never, // buildRunner
      { decrypt: jest.fn((v: string) => v) } as never,
      { getProvider: jest.fn(() => ({})) } as never,
      routes as never,
      {} as never,
      { getCloneCredentials: jest.fn(async () => null) } as never,
      { acquire: jest.fn(() => jest.fn()) } as never,
      { environmentFor: jest.fn(async () => null) } as never,
      { enqueue: jest.fn(async () => undefined) } as never,
      { containerRunning: jest.fn(() => false), probeOnce: jest.fn() } as never,
      { defaultHost: jest.fn((slug: string) => `${slug}.fidscript.com`) } as never,
      { candidateGates: jest.fn() } as never,
      { drainPredecessor: jest.fn(async () => undefined) } as never,
      { arm: jest.fn(), reArm: jest.fn(async () => undefined) } as never,
      { evaluate: jest.fn(async () => ({ ok: true })) } as never,
    { decryptedPool: jest.fn(async () => []), poolKeys: jest.fn(async () => []) } as never,
    );
    return { service, prisma, routes };
  }

  it('records the failure AND hands the hostnames to the surviving version', async () => {
    const { service, prisma, routes } = makeService();
    await service.markFailed(
      'deployment-dead',
      'project-1',
      'Command failed: docker build — the exporter ran out of memory',
    );

    // The failure is recorded…
    const failureUpdate = (prisma.deployment.update.mock.calls as unknown[][]).find(
      (call) => (call[0] as { data?: Record<string, unknown> }).data?.status === 'FAILED',
    );
    expect(failureUpdate).toBeTruthy();
    // …and the hostnames follow the surviving version…
    expect(prisma.domain.updateMany).toHaveBeenCalledWith({
      where: { projectId: 'project-1', deploymentId: 'deployment-dead' },
      data: { deploymentId: 'deployment-old' },
    });
    // …and the routers are republished, so the customer's name keeps
    // answering.
    expect(routes.sync).toHaveBeenCalled();
  });
});
