import { DomainCleanupService } from './domain-cleanup.service';

/**
 * Releasing a project's domains when the project is purged.
 *
 * This is the LAST chance to put the customer's captured DNS records back:
 * it runs before the hard delete that would cascade the Domain and
 * ManagedDnsRecord rows away. The release itself is the DNS engine's job —
 * it restores originals and removes created records (website AND email
 * alike) and writes each step to the change log; the cleanup service
 * orchestrates the lifecycle (stand the mail down, drop the row).
 */
describe('releasing a project domains', () => {
  function makeService(options: {
    domains?: Array<Record<string, unknown>>;
  }) {
    const domainDelete = jest.fn(async () => ({ id: 'd1' }));
    const domainConnectionDeleteMany = jest.fn(async () => ({ count: 1 }));
    const prisma = {
      domain: {
        findMany: jest.fn(async () => options.domains ?? []),
        findFirst: jest.fn(async () => options.domains?.[0] ?? null),
        findUnique: jest.fn(async () => options.domains?.[0] ?? null),
        delete: domainDelete,
      },
      emailDomain: { updateMany: jest.fn(async () => ({ count: 0 })) },
      domainConnection: { deleteMany: domainConnectionDeleteMany },
    };
    const release = jest.fn(async () => ({ restored: 0, removed: 0, skipped: 0, errors: [] as string[] }));
    const engine = { release };
    const service = new DomainCleanupService(
      prisma as never,
      { emit: jest.fn() } as never,
      engine as never,
    );
    return { service, prisma, release, domainDelete, domainConnectionDeleteMany };
  }

  it('delegates each domain to the engine and drops the row', async () => {
    const { service, release, domainDelete } = makeService({
      domains: [{ id: 'd1', domain: 'acme.com', dnsMode: 'cloudflare_auto', isCustom: true }],
    });

    const result = await service.releaseForProject('p1');

    expect(result.released).toBe(1);
    expect(release).toHaveBeenCalledWith('d1', 'p1', 'acme.com');
    expect(domainDelete).toHaveBeenCalledWith({ where: { id: 'd1' } });
  });

  it('still drops the DNS connection when there is nothing else to release', async () => {
    const { service, prisma } = makeService({
      domains: [{ id: 'd1', domain: 'acme.com', dnsMode: 'manual', isCustom: true }],
    });

    const result = await service.releaseForProject('p1');

    expect(result.released).toBe(1);
    expect(result.skipped).toBe(0);
    expect(prisma.domainConnection.deleteMany as jest.Mock).toHaveBeenCalledWith({
      where: { projectId: 'p1' },
    });
  });
});
