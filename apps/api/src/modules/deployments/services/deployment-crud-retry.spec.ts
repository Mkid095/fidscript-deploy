import { DeploymentCrudService } from './deployment-crud.service';
import { BadRequestException } from '@nestjs/common';

/**
 * The retry verb, as the row carries it: the SAME row re-enters the queue
 * as its next attempt, the cap is five, and the history is the row's own
 * timeline. A retry is not a new deployment — a different commit is a new
 * row, and this is the platform's answer to "try that one again".
 */
describe('deployment retry (same row, capped)', () => {
  function makeService(row: {
    status: string;
    attempt?: number;
  }) {
    const prisma: any = {
      deployment: {
        findUnique: jest.fn(async () => ({
          id: 'd-fail',
          projectId: 'project-1',
          status: row.status,
          attempt: row.attempt ?? 1,
          stageLog: [],
        })),
        update: jest.fn(async () => ({})),
        findFirst: jest.fn(async () => null),
      },
      project: { findFirst: jest.fn(async () => ({ id: 'project-1' })) },
      release: { findUnique: jest.fn(async () => null) },
      projectSettings: { findUnique: jest.fn(async () => null), updateMany: jest.fn(async () => ({ count: 0 })) },
      buildConfig: { findUnique: jest.fn(async () => null) },
      domain: { findMany: jest.fn(async () => []) },
      projectEnv: { findMany: jest.fn(async () => []) },
    };
    const service = new DeploymentCrudService(
      prisma as never, // 1
      { emit: jest.fn(async () => undefined) } as never, // 2 eventService
      {} as never, // 3 worker
      {} as never, // 4 buildpackProvider
      {} as never, // 5 workspace
      {} as never, // 6 github
      {} as never, // 7 configService
      {} as never, // 8 routes
      {} as never, // 9 envVars
      {
        findProjectWithAccess: jest.fn(async () => ({ id: 'project-1' })),
        checkPermission: jest.fn(async () => undefined),
      } as never, // 10 access
      {} as never, // 11 identity
      {} as never, // 12 apply
      {} as never, // 13 hostnames
      { releaseDomainOwnership: jest.fn(async () => undefined) } as never, // 14 state
      {} as never, // 15 dockerCommand
      {} as never, // 16 dockerLifecycle
    );
    // The verdict is what the test reads — the row's own write — not the
    // response shaping a live get would do.
    (service as any).resolveId = jest.fn(async () => 'd-fail');
    (service as any).get = jest.fn(async () => ({ retried: true }));

    return { service, prisma };
  }

  it('re-queues a failed row as its next attempt, clearing the previous settle', async () => {
    const { service, prisma } = makeService({ status: 'FAILED', attempt: 1 });

    await service.retry('user-1', 'project-1', 'd-fail');

    const updates = prisma.deployment.update.mock.calls.map(
      (c: unknown[]) => (c[0] as { data?: Record<string, unknown> }).data,
    );
    const requeue = updates.find((d: any) => d?.status === 'QUEUED');
    expect(requeue).toBeDefined();
    expect(requeue!.attempt).toBe(2);
    expect(requeue!.failureReason).toBe(null);
    expect(requeue!.cancelRequestedAt).toBe(null);
    expect(requeue!.completedAt).toBe(null);

    // The timeline gained the retry entry — the history stays on the row.
    const stages = updates.filter((d: any) => d?.stage)?.map((d: any) => d.stage);
    expect(stages).toContain('retry');
  });

  it('refuses a row that has already used all five attempts', async () => {
    const { service } = makeService({ status: 'FAILED', attempt: 5 });
    await expect(service.retry('user-1', 'project-1', 'd-fail')).rejects.toThrow(BadRequestException);
  });

  it('refuses a row that is not failed: a success has nothing to retry', async () => {
    const { service } = makeService({ status: 'SUCCESS' });
    await expect(service.retry('user-1', 'project-1', 'd-fail')).rejects.toThrow(BadRequestException);
  });

  it('refuses a cancellation: a deliberate stop is not a failure to retry', async () => {
    const { service } = makeService({ status: 'CANCELLED' });
    await expect(service.retry('user-1', 'project-1', 'd-fail')).rejects.toThrow(BadRequestException);
  });

  it('refuses a row already back in the queue: the retry is not double-queued', async () => {
    const { service, prisma } = makeService({ status: 'QUEUED', attempt: 2 });
    await expect(service.retry('user-1', 'project-1', 'd-fail')).rejects.toThrow(BadRequestException);
    expect(prisma.deployment.update).not.toHaveBeenCalled();
  });
});
