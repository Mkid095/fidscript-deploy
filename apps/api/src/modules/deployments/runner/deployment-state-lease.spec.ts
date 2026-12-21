import { DeploymentStateService } from './deployment-state.service';

/**
 * The execution lease, tested the way crash recovery reads it: the lane
 * carries a deadline and a driver's name in the database, so a restarted
 * process can tell "a build is alive somewhere, leave it" from "the
 * driver died, take the wheel back". The waker — not the five-minute
 * watchdog — is what notices the lapse on the next wake.
 */
describe('the lane execution lease', () => {
  function makeService(shape: {
    active?: { id: string; status: string } | null;
    leaseUntil?: Date | null;
    laneDriver?: string | null;
  }) {
    const project = {
      id: 'project-1',
      slug: 'soostori',
      type: 'NODE',
      ownerId: 'owner-1',
      deletedAt: null,
    };

    const prisma: any = {
      deployment: {
        findUnique: jest.fn(async ({ where }: any) =>
          shape.active?.id === where.id
            ? { id: where.id, status: shape.active!.status, projectId: 'project-1' }
            : null,
        ),
        update: jest.fn(async () => ({})),
        findMany: jest.fn(async () => []),
        count: jest.fn(async () => 0),
        findFirst: jest.fn(async () => null),
      },
      projectSettings: {
        findUnique: jest.fn(async () => ({
          projectId: 'project-1',
          activeDeploymentId: shape.active?.id ?? null,
          laneLeaseUntil: shape.leaseUntil ?? null,
          laneDriver: shape.laneDriver ?? null,
        })),
        upsert: jest.fn(async () => ({})),
        update: jest.fn(async () => ({ count: 1 })),
        updateMany: jest.fn(async () => ({ count: 0 })),
      },
      projectEnv: { findMany: jest.fn(async () => []) },
      buildConfig: { findUnique: jest.fn(async () => null) },
      release: { update: jest.fn(async () => ({})), findUnique: jest.fn(async () => null) },
      domain: { updateMany: jest.fn(async () => ({ count: 0 })), findMany: jest.fn(async () => []) },
      project: { findUnique: jest.fn(async () => ({ id: 'project-1', slug: 'soostori', type: 'NODE' })), update: jest.fn(async () => ({})) },
    };

    const runDeployment: jest.Mock = jest.fn(async () => undefined);
    const recoverDeployingDeployment: jest.Mock = jest.fn(async () => undefined);
    const service = new DeploymentStateService(
      { on: jest.fn(), emit: jest.fn(async () => undefined) } as never,
      prisma as never,
      { buildAndDeploy: jest.fn(async () => ({})) } as never,
      { decrypt: jest.fn((v: string) => v) } as never,
      { getProvider: jest.fn(() => ({})) } as never,
      { sync: jest.fn(async () => undefined) } as never,
      {} as never,
      { getCloneCredentials: jest.fn(async () => null) } as never,
      { acquire: jest.fn(() => jest.fn()) } as never,
      { environmentFor: jest.fn(async () => null) } as never,
      { enqueue: jest.fn(async () => undefined) } as never,
      {
        containerRunning: jest.fn(() => false),
        probeOnce: jest.fn(() => ({ running: false, healthy: false })),
        waitForHealth: jest.fn(async () => false),
      } as never,
      { defaultHost: jest.fn((slug: string) => `${slug}.fidscript.com`) } as never,
      {
        candidateGates: jest.fn(() => ({
          beforeHealth: jest.fn(async () => undefined),
          afterHealth: jest.fn(async () => undefined),
        })),
      } as never,
      { drainPredecessor: jest.fn(async () => undefined) } as never,
      { arm: jest.fn(() => undefined), reArm: jest.fn(async () => undefined) } as never,
      { evaluate: jest.fn(async () => ({ ok: true, freeMemMb: 1024, needMb: 512 })) } as never,
      { decryptedPool: jest.fn(async () => []), poolKeys: jest.fn(async () => []) } as never,
    );
    // The waker's two re-drive verbs, stubbed so the test reads the
    // DECISION, not the machinery: "it chose to run the build" / "it
    // chose to recover the cutover".
    (service as any).runDeployment = runDeployment;
    (service as any).recoverDeployingDeployment = recoverDeployingDeployment;

    return { service, prisma, runDeployment, recoverDeployingDeployment };
  }

  it('defers while the lane occupant holds a FRESH lease — the build is alive', async () => {
    const now = Date.now();
    const { service, runDeployment, recoverDeployingDeployment } = makeService({
      active: { id: 'd-build', status: 'BUILDING' },
      leaseUntil: new Date(now + 60_000),
      laneDriver: 'worker',
    });

    await service.resumeQueue('project-1');

    // Nothing re-drives: the driver is mid-build and renewing.
    expect(runDeployment).not.toHaveBeenCalled();
    expect(recoverDeployingDeployment).not.toHaveBeenCalled();
  });

  it('re-drives a BUILDING occupant whose lease has LAPSED — the driver died mid-build', async () => {
    const now = Date.now();
    const { service, prisma, runDeployment } = makeService({
      active: { id: 'd-build', status: 'BUILDING' },
      leaseUntil: new Date(now - 1_000),
      laneDriver: 'worker',
    });

    await service.resumeQueue('project-1');

    // The build restarts from scratch: back to PENDING, then driven fresh.
    // A crashed build cannot be resumed, only re-run — and the row's own
    // 15-minute cap still bounds it.
    expect(
      prisma.deployment.update.mock.calls.some(
        (c: unknown[]) =>
          (c[0] as { where?: { id?: string }; data?: Record<string, unknown> }).where?.id ===
            'd-build' &&
          (c[0] as { data?: Record<string, unknown> }).data?.status === 'PENDING',
      ),
    ).toBe(true);
    expect(runDeployment).toHaveBeenCalledWith('d-build', 'project-1', '');
  });

  it('recovers a DEPLOYING occupant whose lease has LAPSED — the cutover, probed not presumed', async () => {
    const now = Date.now();
    const { service, recoverDeployingDeployment } = makeService({
      active: { id: 'd-cutover', status: 'DEPLOYING' },
      leaseUntil: new Date(now - 1_000),
      laneDriver: 'worker',
    });

    await service.resumeQueue('project-1');

    // A crashed cutover is PROBED: a healthy candidate finishes the flip,
    // a dead one fails. Neither is blindly failed, and the re-drive verb
    // is the recovery, not a fresh build.
    expect(recoverDeployingDeployment).toHaveBeenCalledWith('d-cutover', 'project-1');
  });

  it('a null lease on an in-flight occupant reads as LAPSED — nothing to defer on', async () => {
    const now = Date.now();
    const { service, runDeployment } = makeService({
      active: { id: 'd-build', status: 'BUILDING' },
      leaseUntil: null,
      laneDriver: null,
    });

    await service.resumeQueue('project-1');

    // No deadline in the database is not a live lease: a row that claims
    // the lane but never stamped it is an orphan by the lease's own rule,
    // and the waker takes it back.
    expect(runDeployment).toHaveBeenCalledWith('d-build', 'project-1', '');
    void now;
  });
});
