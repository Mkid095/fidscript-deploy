import { DeploymentStateService } from './deployment-state.service';

/**
 * The queue's own semantics, tested the way the handoff's acceptance
 * criteria name them: coalescing to the newest, the supersede reasons,
 * the wake that moves what waits, and the watchdog that re-drives a lane
 * a restart left stuck.
 */
describe('the deployment queue', () => {
  function makeService(queueShape: {
    active?: { id: string; status: string } | null;
    waiting?: Array<{
      id: string;
      commitSha?: string;
      createdAt: Date;
      release?: { commitSha?: string } | null;
    }>;
    liveCommit?: { commitSha: string; id: string }[];
    /** A waiting row's status as it stands at wake time — a cancel that
     *  settled the row before the waker ran. */
    statuses?: Record<string, string>;
    /** The lane's execution-lease deadline, as it stands at wake time. */
    laneLeaseUntil?: Date | null;
    deployingProbe?: {
      containerName?: string;
      running?: boolean;
      healthy?: boolean;
      deploymentUrl?: string;
      timeoutSeconds?: number;
    } | null;
  }) {
    const project = {
      id: 'project-1',
      slug: 'soostori',
      type: 'NODE',
      ownerId: 'owner-1',
      deletedAt: null,
    };
    const releaseOf = (row: { id?: string; commitSha?: string }) => ({
      id: `release-${row.id ?? 'x'}`,
      commitSha: row.commitSha,
      sourceUrl: 'https://github.com/example/soostori.git',
      branch: 'main',
      runtimePort: null,
      imageTag: `fidscript/soostori:${row.id ?? 'x'}`,
    });

    const waitingState: any[] = (queueShape.waiting ?? []).map((row) => ({
      ...row,
      release: row.release ?? releaseOf(row),
      status: queueShape.statuses?.[row.id] ?? 'QUEUED',
    }));

    const prisma: any = {
      deployment: {
        findUnique: jest.fn(async ({ where }: any) => {
          // The lane's active row, when the shape names one.
          if (queueShape.active?.id === where.id) {
            return { id: where.id, status: queueShape.active!.status };
          }
          if (where.id === 'deployment-1') {
            return {
              id: 'deployment-1',
              projectId: 'project-1',
              status: 'PENDING',
              releaseId: 'release-1',
              createdAt: new Date('2026-11-16T00:00:00Z'),
              project,
              release: releaseOf({ commitSha: 'abc123' }),
            };
          }
          return null;
        }),
        update: jest.fn(async (args: any) => {
          const id = args?.where?.id;
          const status = args?.data?.status;
          if (id && status && waitingState.some((r) => r.id === id)) {
            const row = waitingState.find((r) => r.id === id)!;
            row.status = status;
            if (args.data.failureReason !== undefined) row.failureReason = args.data.failureReason;
            if (args.data.supersededById !== undefined) row.supersededById = args.data.supersededById;
          }
          return {};
        }),
        findMany: jest.fn(async (args: any) => {
          // The waker's read of the waiting rows: the coalesce input. The
          // list moves as the waker settles rows — recorded SUPERSEDED or
          // CANCELLED rows are no longer QUEUED, which is what makes the
          // wake loop terminate, in the mock exactly as in the database.
          if (args?.where?.status === 'QUEUED') {
            return waitingState
              .filter((row) => row.status === 'QUEUED')
              .map((row) => ({ ...row }))
              .sort((a, b) =>
                b.createdAt.getTime() - a.createdAt.getTime());
          }
          // The watchdog's read of the in-flight rows.
          if (args?.where?.status?.in) {
            return [];
          }
          return [];
        }),
        count: jest.fn(async () => 0),
        findFirst: jest.fn(async (args: any) => {
          // The waker's "is this commit already in production" read.
          if (args?.where?.release?.commitSha !== undefined) {
            const sha = args.where.release.commitSha;
            const hit = (queueShape.liveCommit ?? []).find(
              (live) => live.commitSha === sha,
            );
            return hit ? { id: hit.id } : null;
          }
          // The cleanup read.
          return null;
        }),
      },
      projectSettings: {
        findUnique: jest.fn(async () => ({
          projectId: 'project-1',
          activeDeploymentId:
            queueShape.active?.id ?? (queueShape.active === null ? null : null),
          laneLeaseUntil: queueShape.laneLeaseUntil ?? null,
          laneDriver: 'worker',
        })),
        upsert: jest.fn(async () => ({})),
        updateMany: jest.fn(async () => ({ count: 0 })),
      },
      projectEnv: { findMany: jest.fn(async () => []) },
      buildConfig: { findUnique: jest.fn(async () => null) },
      release: {
        update: jest.fn(async () => ({})),
        findUnique: jest.fn(async () => null),
      },
      domain: {
        updateMany: jest.fn(async () => ({ count: 1 })),
        findMany: jest.fn(async () => []),
      },
      project: {
        findUnique: jest.fn(async () => ({ id: 'project-1', slug: 'soostori', type: 'NODE' })),
        update: jest.fn(async () => ({})),
      },
    };

    const runDeployment: jest.Mock = jest.fn(async () => undefined);
    const service = new DeploymentStateService(
      {
        on: jest.fn(),
        emit: jest.fn(async () => undefined),
      } as never,
      prisma as never,
      { buildAndDeploy: jest.fn(async () => ({}) ) } as never,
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
        waitForHealth: jest.fn(async () => queueShape.deployingProbe?.healthy ?? false),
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

    // The waker delegates its run to runDeployment — point it at the mock
    // so the test reads "what did the queue decide to run", not "how the
    // build went".
    (service as any).runDeployment = runDeployment;

    return { service, prisma, runDeployment };
  }

  function updatesOf(prisma: any, deploymentId: string) {
    return (prisma.deployment.update.mock.calls as unknown[][]).filter(
      (call) =>
        (call[0] as { where?: { id?: string } })?.where?.id === deploymentId,
    );
  }

  it('coalesces to the newest commit: the oldest waiting rows are superseded, the newest runs', async () => {
    // The lane is free, three commits wait, the newest is the one that
    // ships.
    const { service, prisma, runDeployment } = makeService({
      active: null,
      waiting: [
        { id: 'd-old-1', commitSha: '1111111', createdAt: new Date('2026-12-01T00:00:00Z') },
        { id: 'd-old-2', commitSha: '2222222', createdAt: new Date('2026-12-01T00:01:00Z') },
        { id: 'd-newest', commitSha: '3333333', createdAt: new Date('2026-12-01T00:02:00Z') },
      ],
    });

    await service.resumeQueue('project-1');

    // The two older commits are recorded superseded, with the reason that
    // says which commit will ship instead — not FAILED, not BLOCKED.
    const old1 = updatesOf(prisma, 'd-old-1').map((c) =>
      (c[0] as { data?: Record<string, unknown> }).data,
    );
    const old2 = updatesOf(prisma, 'd-old-2').map((c) =>
      (c[0] as { data?: Record<string, unknown> }).data,
    );
    expect(old1.some((d) => d?.status === 'SUPERSEDED')).toBe(true);
    expect(old1.some((d) => d?.supersededById === 'd-newest')).toBe(true);
    expect(
      old1.some((d) =>
        /3333333/.test(String((d as any)?.failureReason ?? '')),
      ),
    ).toBe(true);
    expect(old2.some((d) => d?.status === 'SUPERSEDED')).toBe(true);

    // The newest is what the lane takes on.
    expect(runDeployment).toHaveBeenCalledTimes(1);
    expect(runDeployment.mock.calls[0][0]).toBe('d-newest');
  });

  it('names the newest row, not a commit, when the waiting rows have no commit of their own', async () => {
    const { service, prisma } = makeService({
      active: null,
      waiting: [
        { id: 'd-a', commitSha: '', createdAt: new Date('2026-12-01T00:00:00Z') },
        { id: 'd-b', commitSha: '', createdAt: new Date('2026-12-01T00:01:00Z') },
      ],
    });

    await service.resumeQueue('project-1');

    // The reason must not say "commit " with nothing after it: a row the
    // branch-head read could not name a commit for still explains itself.
    const reasons = (
      (prisma.deployment.update.mock.calls as unknown[][]).map(
        (c) => ((c[0] as { data?: Record<string, unknown> }).data ?? {}) as Record<string, unknown>,
      )
    ).map((d) => String(d.failureReason ?? ''));
    expect(reasons.some((r) => /the newest queued deployment/.test(r))).toBe(true);
    expect(reasons.some((r) => /commit  —|commit \u2014/.test(r))).toBe(false);
  });

  it('does not run a commit that is already in production — it supersedes itself and the rest', async () => {
    const { service, prisma, runDeployment } = makeService({
      active: null,
      waiting: [
        { id: 'd-a', commitSha: '1111111', createdAt: new Date('2026-12-01T00:00:00Z') },
        { id: 'd-dup', commitSha: '3333333', createdAt: new Date('2026-12-01T00:01:00Z') },
      ],
      liveCommit: [{ commitSha: '3333333', id: 'd-live' }],
    });

    await service.resumeQueue('project-1');

    // The newest waiting row duplicates production: it is superseded, not
    // rebuilt…
    expect(
      updatesOf(prisma, 'd-dup').some((d) =>
        (d[0] as { data?: Record<string, unknown> }).data?.status === 'SUPERSEDED',
      ),
    ).toBe(true);
    // …and so is the older one, which it covered.
    expect(
      updatesOf(prisma, 'd-a').some((d) =>
        (d[0] as { data?: Record<string, unknown> }).data?.status === 'SUPERSEDED',
      ),
    ).toBe(true);
    expect(runDeployment).not.toHaveBeenCalled();
  });

  it('defers while the lane occupant holds a FRESH lease — the build is alive', async () => {
    const { service, runDeployment } = makeService({
      active: { id: 'd-active', status: 'BUILDING' },
      laneLeaseUntil: new Date(Date.now() + 60_000),
      waiting: [
        { id: 'd-a', commitSha: '1111111', createdAt: new Date() },
      ],
    });

    await service.resumeQueue('project-1');

    // Nothing re-drives: the occupant is mid-build and renewing its lease.
    // It settles and wakes the queue itself.
    expect(runDeployment).not.toHaveBeenCalled();
  });

  it('re-drives a stranded lane holder: a QUEUED occupant nobody drives is an orphan, not a blocker', async () => {
    // The 2026-12-14 soostori deadlock: the API died between grabbing the
    // lane and starting the build, leaving activeDeploymentId pointed at a
    // QUEUED row no process would ever run. Every later deployment sat
    // "waiting for deployment … to finish" behind it forever. The waker
    // must now see through it: the occupant is in the waiting list, so the
    // coalesce drives or supersedes it.
    const { service, prisma, runDeployment } = makeService({
      active: { id: 'd-stale', status: 'QUEUED' },
      waiting: [
        { id: 'd-stale', commitSha: '1111111', createdAt: new Date(Date.now() - 120_000) },
        { id: 'd-new', commitSha: '2222222', createdAt: new Date() },
      ],
    });

    await service.resumeQueue('project-1');

    // The stranded holder was superseded by the newer commit…
    expect(updatesOf(prisma, 'd-stale').some(
      (c) => (c[0] as { data?: Record<string, unknown> }).data?.status === 'SUPERSEDED',
    )).toBe(true);
    // …and the newest row is what runs — the lane moved on.
    expect(runDeployment).toHaveBeenCalledTimes(1);
    expect(String(runDeployment.mock.calls[0][0])).toContain('d-new');
  });

  it('a stranded lane holder re-drives ITSELF: runDeployment does not wait on its own row', async () => {
    // The full crash window: the row took the lane, the process died before
    // it built, and a waker now drives the very row that holds the lane.
    // Waiting on itself is the deadlock — the re-drive must pass the lane
    // gate and reach the build.
    const { service, prisma } = makeService({
      active: { id: 'd-stale', status: 'QUEUED' },
      waiting: [
        { id: 'd-stale', commitSha: '1111111', createdAt: new Date() },
      ],
    });
    // The waker's read of the row needs the full shape the runner works
    // from — project, release, ids.
    prisma.deployment.findUnique.mockImplementation(async ({ where }: any) =>
      where.id === 'd-stale'
        ? {
            id: 'd-stale',
            projectId: 'project-1',
            status: 'QUEUED',
            releaseId: 'release-d-stale',
            createdAt: new Date(),
            project: {
              id: 'project-1',
              slug: 'soostori',
              type: 'NODE',
              ownerId: 'owner-1',
              deletedAt: null,
            },
            release: {
              id: 'release-d-stale',
              commitSha: '1111111',
              sourceUrl: 'https://github.com/example/soostori.git',
              branch: 'main',
              runtimePort: 3000,
              imageTag: 'fidscript/soostori:1111111',
            },
          }
        : null,
    );

    // This test drives the build, so the runner's build must answer with a
    // real shape (the shared stub returns an empty object the coalesce
    // tests never reach).
    (service as any).buildRunner.buildAndDeploy.mockResolvedValue({
      buildResult: {
        imageTag: 'fidscript/soostori:1111111',
        port: 3000,
        buildDurationMs: 100,
      },
      deployResult: {
        containerId: 'fidscript-soostori-d-stale',
        deploymentUrl: 'https://soostori.fidscript.com',
        success: true,
        deployDurationMs: 100,
      },
    });

    // makeService stubs the runner out for the coalesce tests — this test
    // drives the REAL runDeployment, so the lane gate itself is what is
    // under the glass.
    await (DeploymentStateService.prototype as any).runDeployment.call(
      service,
      'd-stale',
      'project-1',
      'owner-1',
    );

    // The build was reached (the gate passed)…

    expect((service as any).buildRunner.buildAndDeploy).toHaveBeenCalled();
    // …and the row never recorded "waiting for itself" on the timeline.
    expect(
      updatesOf(prisma, 'd-stale').some(
        (c) => (c[0] as { data?: Record<string, unknown> }).data?.stage === 'waiting',
      ),
    ).toBe(false);
  });

  it('a waiting row an operator cancelled is not run, superseded, or touched by the wake', async () => {
    // The cancel settled the row before the wake ran: it is no longer
    // QUEUED, and a settle is not a thing the queue re-opens. The wake
    // drives the remaining row and leaves the cancelled one exactly where
    // it was put.
    const { service, prisma, runDeployment } = makeService({
      active: null,
      waiting: [
        { id: 'd-cancelled', commitSha: '1111111', createdAt: new Date(Date.now() - 120_000) },
        { id: 'd-new', commitSha: '2222222', createdAt: new Date() },
      ],
      statuses: { 'd-cancelled': 'CANCELLED' },
    });

    await service.resumeQueue('project-1');

    expect(runDeployment).toHaveBeenCalledTimes(1);
    expect(String(runDeployment.mock.calls[0][0])).toContain('d-new');
    // The cancelled row took no update at all — no SUPERSEDED, no status.
    expect(updatesOf(prisma, 'd-cancelled')).toHaveLength(0);
  });

  it('a failure wakes the queue: markFailed releases the lane and resumes it', async () => {
    const { service, prisma } = makeService({ active: null, waiting: [] });

    await service.markFailed('deployment-1', 'project-1', 'the build broke');

    const reasons = (prisma.deployment.update.mock.calls
        .map((c: unknown[]) => (c[0] as { data?: Record<string, unknown> }).data) as Record<string, unknown>[])
      .map((d) => d?.failureReason ?? '');
    expect(prisma.deployment.update.mock.calls.some(
      (c: unknown[]) =>
        (c[0] as { data?: Record<string, unknown> }).data?.status === 'FAILED',
    )).toBe(true);
    expect(reasons).toContain('the build broke');

    // The settle moved the queue: the waker ran for the project, and its
    // waker event is what a cancel or a finalize would send.
    const resume = (prisma.deployment.findMany.mock.calls as unknown[][]).find(
      (c) =>
        ((c[0] as { where?: Record<string, unknown> })?.where as any)
          ?.status === 'QUEUED',
    );
    expect(resume).toBeDefined();
  });

  it('does not re-drive a build this process is running (a status regression is not an orphan)', async () => {
    const { service, runDeployment } = makeService({
      active: { id: 'd-live', status: 'BUILDING' },
      waiting: [
        { id: 'd-w', commitSha: '9999999', createdAt: new Date() },
      ],
    });
    // The lane's active row is the newest waiting row's predecessor and
    // it is building in THIS process — the waker must defer to it, not
    // double-drive it through a second build loop.
    (service as any).inFlight.add('d-live');

    await service.resumeQueue('project-1');

    expect(runDeployment).not.toHaveBeenCalled();
  });

  it('the watchdog leaves alone a build that is running in this process', async () => {
    const { service, prisma, runDeployment } = makeService({ active: null });
    prisma.deployment.findMany.mockImplementation(async (args: any) => {
      if (args?.where?.status?.in) {
        return [
          { id: 'd-own', projectId: 'project-1', status: 'BUILDING' },
          { id: 'd-orphan', projectId: 'project-1', status: 'BUILDING' },
        ];
      }
      return [];
    });
    // d-own is this process's build: the watchdog must not reset it to
    // PENDING or re-drive it. d-orphan is someone else's leftover: the
    // watchdog re-drives it.
    (service as any).inFlight.add('d-own');

    await (service as any).watch();

    const touched: string[] = [];
    for (const call of prisma.deployment.update.mock.calls as unknown[][]) {
      const c = call[0] as { where?: { id?: string }; data?: Record<string, unknown> };
      if (c?.where?.id) touched.push(c.where.id);
    }
    // The reset-to-PENDING writes: only the orphan's id, never the own build's.
    const pendingWrites = touched.filter((id) => id === 'd-orphan');
    expect(pendingWrites.length).toBeGreaterThan(0);
    expect(touched.filter((id) => id === 'd-own')).toHaveLength(0);
    expect(runDeployment).toHaveBeenCalledWith('d-orphan', 'project-1', '');
    expect(
      runDeployment.mock.calls.some((c: unknown[]) => c[0] === 'd-own'),
    ).toBe(false);
  });

  it('the watchdog re-drives a BUILDING row a restart orphaned', async () => {
    const { service, prisma, runDeployment } = makeService({ active: null });
    const findMany = prisma.deployment.findMany;
    findMany.mockImplementation(async (args: any) => {
      if (args?.where?.status?.in) {
        // A restart died mid-build: the row still says BUILDING.
        return [{ id: 'deployment-1', projectId: 'project-1', status: 'BUILDING' }];
      }
      return [];
    });

    await (service as any).watch();

    // Back to PENDING, then re-driven through the same path a create uses.
    expect(
      prisma.deployment.update.mock.calls.some(
        (c: unknown[]) =>
          (c[0] as { where?: { id?: string }; data?: Record<string, unknown> }).where?.id ===
            'deployment-1' &&
          (c[0] as { data?: Record<string, unknown> }).data?.status === 'PENDING',
      ),
    ).toBe(true);
    expect(runDeployment).toHaveBeenCalledWith(
      'deployment-1',
      'project-1',
      '',
    );
  });

  it('the watchdog finishes a stuck DEPLOYING cutover when its container answers', async () => {
    const { service, prisma } = makeService({
      active: null,
      deployingProbe: { healthy: true },
    });
    const findMany = prisma.deployment.findMany;
    findMany.mockImplementation(async (args: any) => {
      if (args?.where?.status?.in) {
        return [{ id: 'deployment-1', projectId: 'project-1', status: 'DEPLOYING' }];
      }
      return [];
    });
    // The probe the recovery makes: the container is up and answering.
    prisma.deployment.findUnique.mockImplementation(async ({ where }: any) => ({
      id: where.id,
      projectId: 'project-1',
      status: 'DEPLOYING',
      releaseId: 'release-1',
      release: {
        id: 'release-1',
        commitSha: 'abc123',
        runtimePort: 3000,
        imageTag: 'fidscript/soostori:v1',
      },
      project: {
        id: 'project-1',
        slug: 'soostori',
        type: 'NODE',
        ownerId: 'owner-1',
        deletedAt: null,
      },
    }));
    prisma.domain.findMany.mockImplementation(async () => []);

    await (service as any).watch();

    // The flip ran: the row is a success, the lane released, the queue
    // woken — the exact moves a live cutover would have made.
    const success = (
      prisma.deployment.update.mock.calls
        .map((c: unknown[]) => (c[0] as { data?: Record<string, unknown> }).data)
        .filter((d: any) => d?.status === 'SUCCESS') as Record<string, unknown>[]
    );
    expect(success.length).toBeGreaterThan(0);
    expect(
      prisma.projectSettings.updateMany.mock.calls.some(
        (c: unknown[]) =>
          ((c[0] as { data?: Record<string, unknown> }).data?.activeDeploymentId ??
            null) === null,
      ),
    ).toBe(true);
  });
});
