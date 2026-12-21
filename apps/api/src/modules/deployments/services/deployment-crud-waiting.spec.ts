import { DeploymentCrudService } from './deployment-crud.service';

/**
 * The live blocker of a queued row.
 *
 * The lane is the single blocker: while it points at a deployment that is
 * genuinely in flight, a waiting row queues behind it — and the API says
 * so, with the occupant's id/status/stage. When the lane is free, or the
 * occupant has already settled, there is no blocker: the answer is null,
 * and the UI says "the lane is free, the next tick starts this" instead of
 * inventing a "waiting for deployment …" about a row that finished hours
 * ago. That invented message is the dashboard bug this exists to keep
 * dead (a SUCCESS row showing a waiting line, 2026-12-14).
 */
describe('the live blocker of a queued row', () => {
  function makeService(
    laneOccupantId: string | null,
    occupant: Record<string, unknown> | null,
  ) {
    const prisma: any = {
      projectSettings: {
        findUnique: jest.fn(async () => ({ activeDeploymentId: laneOccupantId })),
      },
      deployment: { findUnique: jest.fn(async () => occupant) },
    };
    const service = new DeploymentCrudService(
      prisma as never,
      { emit: jest.fn(async () => undefined) } as never,
      {} as never, // worker
      {} as never, // buildpackProvider
      {} as never, // workspace
      {} as never, // github
      { get: jest.fn() } as never, // configService
      { sync: jest.fn(async () => undefined) } as never, // routes
      {} as never, // envVars
      {} as never, // access
      {} as never, // identity
      {} as never, // apply
      { defaultHost: jest.fn((slug: string) => `${slug}.fidscript.com`) } as never,
      {} as never, // state
      { containerRunning: jest.fn(() => false) } as never, // dockerCommand
      { stop: jest.fn(async () => undefined) } as never, // dockerLifecycle
    );
    return { service, prisma };
  }

  const waitingFor = (s: DeploymentCrudService, self: string) =>
    (s as unknown as {
      waitingFor: (d: Record<string, unknown>) => Promise<Record<string, unknown> | null>;
    }).waitingFor({ projectId: 'project-1', id: self });

  it('names the occupant while the lane is genuinely held by in-flight work', async () => {
    const { service } = makeService('d-occupant', {
      id: 'd-occupant',
      status: 'BUILDING',
      stage: 'building',
      createdAt: new Date('2026-12-14T11:00:00Z'),
    });
    await expect(waitingFor(service, 'd-me')).resolves.toEqual({
      deploymentId: 'd-occupant',
      status: 'building',
      stage: 'building',
      startedAt: '2026-12-14T11:00:00.000Z',
    });
  });

  it('says there is no blocker when the lane is free', async () => {
    const { service } = makeService(null, null);
    await expect(waitingFor(service, 'd-me')).resolves.toBeNull();
  });

  it('says there is no blocker when the occupant has settled — a finished deployment is not a blocker', async () => {
    const { service } = makeService('d-done', {
      id: 'd-done',
      status: 'SUCCESS',
      stage: 'complete',
      createdAt: new Date('2026-12-14T10:00:00Z'),
    });
    await expect(waitingFor(service, 'd-me')).resolves.toBeNull();
  });

  it('never reports the row itself as its own blocker', async () => {
    const { service } = makeService('d-me', {
      id: 'd-me',
      status: 'QUEUED',
      stage: 'waiting',
      createdAt: new Date('2026-12-14T11:00:00Z'),
    });
    await expect(waitingFor(service, 'd-me')).resolves.toBeNull();
  });
});
