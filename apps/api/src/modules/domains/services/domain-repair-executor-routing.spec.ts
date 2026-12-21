import { DomainRepairExecutorService } from './domain-repair-executor.service';

/**
 * The orphan-router repair.
 *
 * A customer hostname pointing at a deployment that never reached SUCCESS
 * is a hostname with no router — the routes renderer publishes a domain's
 * router only for the domains linked to the newest success. The repair is
 * the ownership doctrine in reverse: the name follows the newest surviving
 * version (or is unlinked when there is none), and the republish is raised
 * as a seam event the deployments module owns.
 */
describe('the routing reconfiguration repair', () => {
  function makeService(overrides: {
    linkedStatus?: string;
    survivor?: boolean;
  } = {}) {
    const prisma: any = {
      domain: {
        update: jest.fn(async () => ({})),
      },
      deployment: {
        findUnique: jest.fn(async () =>
          overrides.linkedStatus === undefined ? null : { status: overrides.linkedStatus },
        ),
        findFirst: jest.fn(async () =>
          overrides.survivor === false ? null : { id: 'deployment-old' },
        ),
      },
    };
    const eventService = { emit: jest.fn(async () => undefined) };
    const service = new DomainRepairExecutorService(
      prisma as never,
      eventService as never,
      { renewSsl: jest.fn(), reissueSsl: jest.fn() } as never,
      {} as never,
      { get: jest.fn() } as never,
      {} as never,
    );
    const runAction = (deploymentId: string | null) =>
      (service as unknown as {
        executeAction: (
          d: Record<string, unknown>,
          t: string,
        ) => Promise<void>;
      }).executeAction(
        {
          id: 'domain-1',
          domain: 'soostori.co.ke',
          projectId: 'project-1',
          deploymentId,
          dnsMode: 'cloudflare_auto',
          dnsConnection: { provider: 'CLOUDFLARE' },
        },
        'routing_reconfigured',
      );
    return { service, prisma, eventService, runAction };
  }

  it('re-links a domain pointed at a dead deployment to the newest surviving version and raises the republish event', async () => {
    const { prisma, eventService, runAction } = makeService({ linkedStatus: 'FAILED' });
    await runAction('deployment-dead');
    expect(prisma.deployment.findUnique).toHaveBeenCalledWith({
      where: { id: 'deployment-dead' },
      select: { status: true },
    });
    expect(prisma.domain.update).toHaveBeenCalledWith({
      where: { id: 'domain-1' },
      data: { deploymentId: 'deployment-old' },
    });
    expect(eventService.emit).toHaveBeenCalledWith(
      'domain.routing-repaired',
      'project-1',
      expect.objectContaining({ domainId: 'domain-1', domain: 'soostori.co.ke' }),
      expect.anything(),
    );
  });

  it('does not re-link a domain that already points at a live version — it still republishes', async () => {
    const { prisma, eventService, runAction } = makeService({ linkedStatus: 'SUCCESS' });
    await runAction('deployment-live');
    expect(prisma.domain.update).not.toHaveBeenCalled();
    expect(eventService.emit).toHaveBeenCalledWith(
      'domain.routing-repaired',
      'project-1',
      expect.anything(),
      expect.anything(),
    );
  });

  it('unlinks when no surviving version exists at all — the incident stays open for a person', async () => {
    const { prisma, runAction } = makeService({ linkedStatus: 'FAILED', survivor: false });
    await runAction('deployment-dead');
    expect(prisma.domain.update).toHaveBeenCalledWith({
      where: { id: 'domain-1' },
      data: { deploymentId: null },
    });
  });
});
