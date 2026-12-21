import { DeploymentLifecycleService } from './deployment-lifecycle.service';
import { DeploymentApplyService } from './deployment-apply.service';

/**
 * A settle is a settle: whatever path takes a deployment out of the
 * in-flight states must leave the lane the way it found it — pointer
 * released, queue woken — or the queue behind the project waits on a row
 * no process will ever drive.
 */
describe('settles release the lane and wake the queue', () => {
  it('stopping a cutover releases the lane it held and wakes what waits behind it', async () => {
    const prisma: any = {
      deployment: {
        findUnique: jest.fn(async () => ({
          id: 'dep-1',
          status: 'DEPLOYING',
          projectId: 'project-1',
          project: { slug: 'soostori' },
        })),
        update: jest.fn(async () => ({})),
      },
      projectSettings: { updateMany: jest.fn(async () => ({ count: 1 })) },
    };
    const eventService = { emit: jest.fn(async () => undefined), on: jest.fn() };
    const buildRunner = { stop: jest.fn(async () => undefined) };
    const service = new DeploymentLifecycleService(
      prisma as never,
      eventService as never,
      buildRunner as never,
      {} as never,
    );

    await service.stopDeployment('dep-1', 'owner-1');

    // The settle wrote the status…
    expect(prisma.deployment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'dep-1' },
        data: expect.objectContaining({ status: 'STOPPED' }),
      }),
    );
    // …gave the lane back (the conditional release, so a newer pointer is
    // never clobbered)…
    expect(prisma.projectSettings.updateMany).toHaveBeenCalledWith({
      where: { projectId: 'project-1', activeDeploymentId: 'dep-1' },
      data: { activeDeploymentId: null },
    });
    // …and woke the queue behind it.
    expect(eventService.emit).toHaveBeenCalledWith(
      'deployments.deployment.queue-resume',
      'project-1',
      expect.objectContaining({ deploymentId: 'dep-1' }),
      expect.anything(),
    );
  });

  it('a failed build-config apply records the reason and releases the lane instead of parking the queue on a settled row', async () => {
    const prisma: any = {
      project: {
        findUnique: jest.fn(async () => ({ id: 'project-1', slug: 'soostori', type: 'DOCKER' })),
      },
      projectSettings: {
        findUnique: jest.fn(async () => ({ activeDeploymentId: 'dep-active' })),
        updateMany: jest.fn(async () => ({ count: 1 })),
      },
      deployment: {
        findUnique: jest.fn(async () => ({
          id: 'dep-active',
          status: 'DEPLOYING',
          release: { imageTag: 'fidscript/soostori:v1' },
        })),
        update: jest.fn(async () => ({})),
      },
      buildConfig: { findUnique: jest.fn(async () => null) },
      projectEnv: { findMany: jest.fn(async () => []) },
    };
    const buildRunner = {
      redeployExistingImage: jest.fn(async () => ({
        success: false,
        error: 'the new container would not start',
        containerId: 'c-1',
      })),
    };
    const eventService = { emit: jest.fn(async () => undefined) };
    const service = new DeploymentApplyService(
      prisma as never,
      buildRunner as never,
      { decrypt: jest.fn((v: string) => v) } as never,
      eventService as never,
    );

    const result = await service.applyBuildConfig('project-1');

    expect(result.success).toBe(false);
    // The row settled as FAILED with the reason on it (the stage write)…
    const updates = (prisma.deployment.update.mock.calls as unknown[][]).map(
      (c) => (c[0] as { data?: Record<string, unknown> }).data,
    );
    expect(updates.some((d) => d?.status === 'FAILED')).toBe(true);
    expect(
      updates.some(
        (d) => d?.stage === 'failed' && d?.failureReason === 'the new container would not start',
      ),
    ).toBe(true);
    // …the lane was released…
    expect(prisma.projectSettings.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: { activeDeploymentId: null } }),
    );
    // …and the queue behind it was woken.
    expect(eventService.emit).toHaveBeenCalledWith(
      'deployments.deployment.queue-resume',
      'project-1',
      expect.objectContaining({ deploymentId: 'dep-active' }),
      expect.anything(),
    );
  });
});
