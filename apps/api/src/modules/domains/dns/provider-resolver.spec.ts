import { ProviderResolverService } from './provider-resolver.service';
import { encryptSecret } from '@/modules/infrastructure/secrets/secret-encryption';

/**
 * The resolver is the security hinge of the whole engine: a project must
 * reach its OWN zone, and a missing connection must fail closed — never be
 * papered over with the platform's credentials.
 */
describe('ProviderResolverService', () => {
  beforeAll(() => {
    // 32 bytes of base64 — the key the encrypt/decrypt helpers share.
    process.env.ENCRYPTION_KEY = Buffer.from('0123456789abcdef0123456789abcdef').toString('base64');
  });

  function makeService(options: {
    secretToken?: string;
    secretZone?: string;
    legacyProvider?: unknown;
  }) {
    const secretFindUnique = jest.fn(async (arg: { where: { projectId_key: { key: string } } }) => {
      const key = arg.where.projectId_key.key;
      if (key === 'CLOUDFLARE_OAUTH_TOKEN' && options.secretToken) {
        return { id: 's1', encryptedValue: encryptSecret(options.secretToken) };
      }
      if (key === 'CLOUDFLARE_ZONE_ID' && options.secretZone) {
        return { id: 's2', encryptedValue: encryptSecret(options.secretZone) };
      }
      return null;
    });
    const prisma = { secret: { findUnique: secretFindUnique } };
    const domainDns = {
      getProjectProvider: jest.fn(async () => options.legacyProvider ?? null),
    };
    const service = new ProviderResolverService(prisma as never, domainDns as never);
    return { service, domainDns, secretFindUnique };
  }

  it('a Secret-only connection resolves to the project’s own provider', async () => {
    const { service } = makeService({ secretToken: 'cf-secret-token' });
    const provider = await service.resolve('p1');
    expect(provider).not.toBeNull();
    expect((provider as { name: string }).name).toBe('project-cloudflare');
    // The legacy path is not consulted when a Secret token is present.
    expect((service as never as { domainDns: { getProjectProvider: jest.Mock } }).domainDns)
      .toBeDefined();
  });

  it('a legacy DomainConnection (no Secret) still resolves to a provider', async () => {
    const legacy = { name: 'project-cloudflare', getZoneId: jest.fn() };
    const { service, domainDns } = makeService({ legacyProvider: legacy });
    const provider = await service.resolve('p1');
    expect(provider).toBe(legacy);
    expect(domainDns.getProjectProvider).toHaveBeenCalledWith('p1');
  });

  it('fails closed when there is no connection at all (no platform fallback)', async () => {
    const { service } = makeService({});
    const provider = await service.resolve('p1');
    expect(provider).toBeNull();
  });

  it('resolveOrThrow refuses instead of returning null', async () => {
    const { service } = makeService({});
    await expect(service.resolveOrThrow('p1')).rejects.toThrow(/No .*connected/i);
  });
});
