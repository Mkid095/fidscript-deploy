import { DomainHealthService } from './domain-health.service';

/**
 * `getDnsRecords` reports the state each record actually holds, not a
 * hard-coded "pending".
 *
 * With the account's zone connected, the provider's records are the
 * authority: a wished value that is present reads `ok`, one that is not
 * reads `missing`. Without a connection the platform asks the open internet
 * (DoH); a definite "not there" is `missing`, and a lookup that simply could
 * not be answered is `pending` — never a guess.
 */
describe('getDnsRecords record status', () => {
  function makeService(options: {
    domain?: Record<string, unknown>;
    provider?: Record<string, unknown> | null;
    zoneRecords?: Array<Record<string, unknown>>;
    doh?: (name: string, type: string) => Promise<{ values: string[]; definite: boolean }>;
  }) {
    const domain = options.domain ?? {
      id: 'dom-1',
      projectId: 'p1',
      domain: 'nextmavens.com',
      apexDomain: true,
      dnsMode: 'cloudflare_auto',
      deployment: null,
      dnsConnection: null,
    };
    const prisma = {
      domain: { findFirst: jest.fn(async () => domain) },
      project: { findUnique: jest.fn(async () => ({ slug: 'soostori' })) },
    };
    const getProjectProvider = jest.fn(async () => options.provider ?? null);
    const dns = { getProjectProvider };
    const checks = {
      dohLookup: jest.fn(async (name: string, type: string) =>
        options.doh ? options.doh(name, type) : { values: [], definite: false },
      ),
    };
    const service = new DomainHealthService(
      prisma as never,
      { get: jest.fn((key: string) => (key === 'SERVER_IP' ? '72.61.89.110' : 'apps.local')) } as never,
      { emit: jest.fn() } as never,
      checks as never,
      { ensureAccess: jest.fn() } as never,
      dns as never,
      { listDkimRecords: jest.fn(async () => []) } as never,
      { defaultHost: (slug: string) => `${slug}.fidscript.com`, platformDomain: 'fidscript.com' } as never,
      { desiredEmailRecords: jest.fn(async () => null) } as never,
    );
    return { service, checks, getProjectProvider };
  }

  const find = (records: Array<Record<string, unknown>>, type: string, name: string) =>
    records.find((r) => r.type === type && r.name === name);

  it('reads a connected account’s zone as the authority: present is ok, absent is missing', async () => {
    const provider = {
      getZoneId: jest.fn(async () => 'zone-1'),
      listRecords: jest.fn(async () => [
        { type: 'A', name: 'nextmavens.com', content: '72.61.89.110' },
        { type: 'TXT', name: '_fidscript-verification.nextmavens.com', content: 'FIDScript verified dom-1' },
      ]),
    };
    const { service, checks } = makeService({ provider, zoneRecords: [] });

    const result = await service.getDnsRecords('user', 'p1', 'dom-1');

    const apexA = find(result.records, 'A', '@')!;
    const verification = find(
      result.records,
      'TXT',
      '_fidscript-verification.nextmavens.com',
    )!;
    const mx = find(result.records, 'MX', '@')!;

    // The two records that stand in the zone are live.
    expect(apexA.status).toBe('ok');
    expect(verification.status).toBe('ok');
    // Nothing was written for the email records: the zone says so.
    expect(mx.status).toBe('missing');
    expect(mx.notes).toBeTruthy();
    // The connected zone is the authority — the public lookup is never asked.
    expect(checks.dohLookup).not.toHaveBeenCalled();
  });

  it('with no connection, a public DoH answer that holds the value reads ok', async () => {
    const { service } = makeService({
      provider: null,
      doh: async (name, type) => {
        if (type === 'A' && name === 'nextmavens.com')
          return { values: ['72.61.89.110'], definite: true };
        return { values: [], definite: true };
      },
    });

    const result = await service.getDnsRecords('user', 'p1', 'dom-1');

    expect(find(result.records, 'A', '@')!.status).toBe('ok');
    // The MX is definitely not there publicly.
    expect(find(result.records, 'MX', '@')!.status).toBe('missing');
  });

  it('with no connection, an answer that cannot be determined stays pending', async () => {
    const { service } = makeService({
      provider: null,
      // Every lookup fails to resolve — the network is not a verdict.
      doh: async () => ({ values: [], definite: false }),
    });

    const result = await service.getDnsRecords('user', 'p1', 'dom-1');

    expect(find(result.records, 'A', '@')!.status).toBe('pending');
    expect(find(result.records, 'MX', '@')!.status).toBe('pending');
    // A pending row explains itself.
    expect(find(result.records, 'A', '@')!.notes).toBeTruthy();
  });
});
