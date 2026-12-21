import { DnsEngineService } from './dns-engine.service';
import { fidscriptEmailRecords } from './dns-requirements';

/**
 * The engine's judgement calls: what is safe to apply, what needs the user's
 * go-ahead, and which records a per-service release touches.
 */
function makeService(options: {
  zone?: Array<Record<string, unknown>>;
  tracked?: Array<{ type: string; name: string }>;
  provider?: boolean;
}) {
  const provider = {
    getZoneId: jest.fn(async () => 'zone-1'),
    listRecords: jest.fn(async () => options.zone ?? []),
    createRecord: jest.fn(async () => ({ id: 'new-1' })),
    updateRecord: jest.fn(async () => undefined),
    deleteRecord: jest.fn(async () => undefined),
  };
  const resolver = {
    resolve: jest.fn(async () => (options.provider === false ? null : provider)),
  };
  const prisma = {
    managedDnsRecord: {
      findMany: jest.fn(async () => options.tracked ?? []),
      delete: jest.fn(async () => ({ id: 'r1' })),
    },
    dnsChangeLog: { create: jest.fn(async () => ({ id: 'log-1' })) },
  };
  const domainDns = {
    writeRecord: jest.fn(async () => 'created'),
  };
  const config = { get: jest.fn((k: string) => (k === 'PLATFORM_DOMAIN' ? 'fidscript.com' : k === 'SERVER_IP' ? '203.0.113.9' : '')) };
  const service = new DnsEngineService(prisma as never, config as never, resolver as never, domainDns as never);
  return { service, provider, resolver, domainDns };
}

const ctx = {
  domain: 'acme.com',
  apexDomain: true,
  targetHost: 'acme.apps.fidscript.com',
  serverIp: '203.0.113.9',
  dkimRecords: [],
};

describe('DnsEngineService.plan', () => {
  it('a fresh zone: everything is a safe create, no confirmation needed', async () => {
    const { service } = makeService({ zone: [] });
    const plan = await service.plan('d1', 'p1', 'acme.com', fidscriptEmailRecords(ctx).records);
    expect(plan.changes.every((c) => c.action === 'create' && !c.requiresConfirmation)).toBe(true);
  });

  it('an existing record we already own: an in-place update, safe', async () => {
    const { service } = makeService({
      zone: [{ id: 'x', type: 'TXT', name: 'acme.com', content: 'v=spf1 -all' }],
      tracked: [{ type: 'TXT', name: 'acme.com' }],
    });
    const plan = await service.plan('d1', 'p1', 'acme.com', fidscriptEmailRecords(ctx).records);
    const spf = plan.changes.find((c) => c.record.content === 'v=spf1 mx ~all');
    expect(spf?.action).toBe('update');
    expect(spf?.requiresConfirmation).toBe(false);
  });

  it('a foreign record we do not own: the change needs confirmation', async () => {
    const { service } = makeService({
      zone: [{ id: 'x', type: 'TXT', name: 'acme.com', content: 'v=spf1 include:external.com -all' }],
      tracked: [],
    });
    const plan = await service.plan('d1', 'p1', 'acme.com', fidscriptEmailRecords(ctx).records);
    const spf = plan.changes.find((c) => c.record.name === 'acme.com' && c.record.content === 'v=spf1 mx ~all');
    expect(spf?.requiresConfirmation).toBe(true);
  });

  it('a record already correct is unchanged', async () => {
    const { service } = makeService({
      zone: [{ id: 'x', type: 'TXT', name: 'acme.com', content: 'v=spf1 mx ~all' }],
      tracked: [{ type: 'TXT', name: 'acme.com' }],
    });
    const plan = await service.plan('d1', 'p1', 'acme.com', fidscriptEmailRecords(ctx).records);
    const spf = plan.changes.find((c) => c.record.content === 'v=spf1 mx ~all');
    expect(spf?.action).toBe('unchanged');
  });
});

describe('DnsEngineService.release', () => {
  it('restores a captured original when the provider record is known', async () => {
    const provider = {
      getZoneId: jest.fn(async () => 'zone-1'),
      updateRecord: jest.fn(async () => undefined),
      createRecord: jest.fn(async () => undefined),
      deleteRecord: jest.fn(async () => undefined),
    };
    const resolver = { resolve: jest.fn(async () => provider) };
    const prisma = {
      managedDnsRecord: {
        findMany: jest.fn(async () => [
          {
            id: 'r1',
            type: 'MX',
            name: 'acme.com',
            value: 'mail.acme.com',
            originalValue: 'aspmx.l.google.com',
            originalTtl: 300,
            providerRecordId: 'rec-9',
            ttl: 300,
            priority: 10,
            proxied: false,
            source: 'email',
          },
        ]),
        delete: jest.fn(async () => ({ id: 'r1' })),
      },
      dnsChangeLog: { create: jest.fn(async () => ({ id: 'log' })) },
    };
    const service = new DnsEngineService(prisma as never, { get: jest.fn() } as never, resolver as never, {} as never);

    const result = await service.release('d1', 'p1', 'acme.com', ['email']);

    expect(result.restored).toBe(1);
    expect(provider.updateRecord).toHaveBeenCalledWith(
      expect.objectContaining({ recordId: 'rec-9', content: 'aspmx.l.google.com' }),
    );
  });

  it('removes a record the platform created when nothing stood there before', async () => {
    const provider = {
      getZoneId: jest.fn(async () => 'zone-1'),
      updateRecord: jest.fn(async () => undefined),
      createRecord: jest.fn(async () => undefined),
      deleteRecord: jest.fn(async () => undefined),
    };
    const resolver = { resolve: jest.fn(async () => provider) };
    const prisma = {
      managedDnsRecord: {
        findMany: jest.fn(async () => [
          {
            id: 'r2',
            type: 'TXT',
            name: 'acme.com',
            value: 'FIDScript verified',
            originalValue: null,
            providerRecordId: 'rec-7',
            ttl: 300,
            priority: null,
            proxied: false,
            source: 'verification',
          },
        ]),
        delete: jest.fn(async () => ({ id: 'r2' })),
      },
      dnsChangeLog: { create: jest.fn(async () => ({ id: 'log' })) },
    };
    const service = new DnsEngineService(prisma as never, { get: jest.fn() } as never, resolver as never, {} as never);

    const result = await service.release('d1', 'p1', 'acme.com', ['verification']);

    expect(result.removed).toBe(1);
    expect(provider.deleteRecord).toHaveBeenCalledWith(
      expect.objectContaining({ recordId: 'rec-7' }),
    );
  });
});

describe('DnsEngineService.adopt', () => {
  function makeAdoptService(
    zone: Array<{
      id: string;
      type: string;
      name: string;
      content: string;
      ttl?: number;
      priority?: number;
      proxied?: boolean;
    }>,
    existingLedger: Array<{ id: string; type: string; name: string; providerRecordId?: string | null }> = [],
  ) {
    const provider = {
      getZoneId: jest.fn(async () => 'zone-1'),
      listRecords: jest.fn(async (opts: { name?: string; type?: string }) =>
        zone.filter(
          (r) =>
            (opts.name ? r.name === opts.name : true) &&
            (opts.type ? r.type === opts.type : true),
        ),
      ),
      createRecord: jest.fn(async () => ({ id: 'new' })),
      updateRecord: jest.fn(async () => undefined),
      deleteRecord: jest.fn(async () => undefined),
    };
    const resolver = { resolve: jest.fn(async () => provider) };
    const prisma = {
      managedDnsRecord: {
        findUnique: jest.fn(async () => existingLedger[0] ?? null),
        create: jest.fn(async () => ({ id: 'created' })),
        update: jest.fn(async () => ({ id: 'x' })),
        findMany: jest.fn(async () => []),
      },
      dnsChangeLog: { create: jest.fn(async () => ({ id: 'log' })) },
    };
    const service = new DnsEngineService(prisma as never, { get: jest.fn() } as never, resolver as never, {} as never);
    return { service, provider, prisma };
  }

  const desired = (over: Record<string, unknown> = {}) => ({
    service: 'fidscript-email' as const,
    source: 'email' as const,
    zoneId: '',
    type: 'TXT' as const,
    name: 'acme.com',
    content: 'v=spf1 mx ~all',
    ttl: 300,
    ...over,
  });

  it('claims a legacy record already at its value, snapshotting the original', async () => {
    const { service, provider, prisma } = makeAdoptService([
      { id: 'rec-spf', type: 'TXT', name: 'acme.com', content: 'v=spf1 mx ~all', ttl: 300, proxied: false },
    ]);
    const result = await service.adopt('d1', 'p1', 'acme.com', [desired()]);
    expect(result.adopted).toBe(1);
    expect(prisma.managedDnsRecord.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          providerRecordId: 'rec-spf',
          originalValue: 'v=spf1 mx ~all',
          source: 'email',
        }),
      }),
    );
    // Read-only: nothing is written to the provider while adopting.
    expect(provider.createRecord).not.toHaveBeenCalled();
    expect(provider.updateRecord).not.toHaveBeenCalled();
    expect(provider.deleteRecord).not.toHaveBeenCalled();
  });

  it('leaves a foreign record (different content) entirely alone', async () => {
    const { service, prisma } = makeAdoptService([
      { id: 'rec-ext', type: 'TXT', name: 'acme.com', content: 'v=spf1 include:external.com ~all' },
    ]);
    const result = await service.adopt('d1', 'p1', 'acme.com', [desired()]);
    expect(result.preserved).toBe(1);
    expect(result.adopted).toBe(0);
    expect(prisma.managedDnsRecord.create).not.toHaveBeenCalled();
  });

  it('does not duplicate a record already in the ledger', async () => {
    const { service, prisma } = makeAdoptService(
      [{ id: 'rec-spf', type: 'TXT', name: 'acme.com', content: 'v=spf1 mx ~all' }],
      [{ id: 'ledger-1', type: 'TXT', name: 'acme.com', providerRecordId: 'rec-spf' }],
    );
    const result = await service.adopt('d1', 'p1', 'acme.com', [desired()]);
    expect(result.already).toBe(1);
    expect(result.adopted).toBe(0);
    expect(prisma.managedDnsRecord.create).not.toHaveBeenCalled();
  });

  it('adopts nothing when the name holds no record at all', async () => {
    const { service, prisma } = makeAdoptService([]);
    const result = await service.adopt('d1', 'p1', 'acme.com', [desired()]);
    expect(result.adopted).toBe(0);
    expect(result.preserved).toBe(0);
    expect(prisma.managedDnsRecord.create).not.toHaveBeenCalled();
  });
});
