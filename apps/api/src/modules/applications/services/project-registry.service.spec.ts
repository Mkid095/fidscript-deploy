import { ProjectRegistryService } from './project-registry.service';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';

/**
 * The project-level registry, at its seams.
 *
 * The rules that keep this honest: connecting an account assigns nothing;
 * only a sign-in the registry accepted counts as verified; a connection
 * that did not reach the registry is reported as not connected, never as
 * connected; an assignment is a project fact, deletable without touching
 * the registry; and a credential never leaves in the clear.
 */

interface AccountRow {
  id: string;
  name: string;
  email?: string;
  source?: 'GENERATED' | 'CONNECTED';
  credentialEnc?: string;
  verifiedAt?: Date | null;
}

function makeService(opts: {
  accounts?: AccountRow[];
  connections?: any[];
  assignments?: any[];
  provision?: (...args: any[]) => Promise<any>;
  revoke?: (...args: any[]) => Promise<any>;
  cataloguePackages?: Array<{ name: string; version: string; description?: string }>;
} = {}) {
  const accounts = opts.accounts ?? [];
  const connections = opts.connections ?? [];
  const assignments = opts.assignments ?? [];

  const prisma: any = {
    registryAccount: {
      findUnique: jest.fn(async ({ where }: any) =>
        where.name
          ? accounts.find((a) => a.name === where.name) ?? null
          : accounts.find((a) => a.id === where.id) ?? null,
      ),
      create: jest.fn(async ({ data }: any) => {
        const created = { id: `acc-${accounts.length + 1}`, ...data };
        accounts.push(created);
        return created;
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const row = accounts.find((a) => a.id === where.id);
        return { ...row, ...data };
      }),
      delete: jest.fn(async () => ({ id: 'gone' })),
    },
    projectRegistryConnection: {
      findFirst: jest.fn(async ({ where }: any) => {
        if (where.id) return connections.find((c) => c.id === where.id) ?? null;
        return (
          connections.find(
            (c) =>
              c.projectId === where.projectId &&
              (where.registryAccountId
                ? c.registryAccountId === where.registryAccountId
                : true),
          ) ?? null
        );
      }),
      findMany: jest.fn(async ({ where }: any) =>
        connections.filter((c) => c.projectId === where?.projectId),
      ),
      findUniqueOrThrow: jest.fn(async ({ where }: any) => {
        const row = connections.find((c) => c.id === where.id);
        if (!row) throw new Error('no such connection');
        const account =
          row.account ?? accounts.find((a) => a.id === row.registryAccountId);
        return { ...row, account };
      }),
      upsert: jest.fn(async ({ create, update, where }: any) => {
        const existing = connections.find(
          (c) =>
            c.projectId === where.projectId_registryAccountId.projectId &&
            c.registryAccountId === where.projectId_registryAccountId.registryAccountId,
        );
        if (existing) return { ...existing, ...update };
        const created = { ...create, id: `conn-${connections.length + 1}` };
        connections.push(created);
        return created;
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const row = connections.find((c) => c.id === where.id);
        return { ...row, ...data };
      }),
      count: jest.fn(async ({ where }: any) =>
        connections.filter((c) => {
          if (c.registryAccountId !== where.registryAccountId) return false;
          if (where.state && c.state === where.state.not) return false;
          if (where.id && c.id === where.id.not) return false;
          return true;
        }).length,
      ),
    },
    projectPackageAssignment: {
      findMany: jest.fn(async ({ where }: any) =>
        assignments.filter((a) => a.projectId === where?.projectId),
      ),
      findUnique: jest.fn(async ({ where }: any) =>
        assignments.find(
          (a) =>
            a.projectId === where.projectId_packageName.projectId &&
            a.packageName === where.projectId_packageName.packageName,
        ),
      ),
      upsert: jest.fn(async ({ create, update, where }: any) => ({
        id: `as-${assignments.length + 1}`,
        ...create,
        ...update,
      })),
      delete: jest.fn(async ({ where }: any) => ({ id: where.id })),
    },
    packageNotice: {
      groupBy: jest.fn(async () => []),
    },
  };
  const crypto: any = {
    encrypt: jest.fn((s: string) => `enc:${s}`),
    decrypt: jest.fn((s: string) => s.replace(/^enc:/, '')),
  };
  const config: any = { get: jest.fn(() => '') };
  const events: any = { emit: jest.fn() };
  const catalogueService: any = {
    catalogue: jest.fn(async () => ({
      registryUrl: 'https://registry.example.com',
      tokenUrl: 'https://registry.example.com/-/static/token',
      packages: opts.cataloguePackages ?? [],
      reachable: true,
    })),
  };
  const provider: any = {
    provision: jest.fn(
      opts.provision ?? (async () => ({ ok: true, token: 'minted.token' })),
    ),
    revoke: jest.fn(
      opts.revoke ?? (async () => ({ ok: true })),
    ),
    address: jest.fn(() => ({
      registryUrl: 'https://registry.example.com',
      tokenUrl: 'https://registry.example.com/-/static/token',
    })),
    revocation: 'supported',
  };
  const service = new ProjectRegistryService(
    prisma,
    crypto,
    config,
    events,
    catalogueService,
    provider,
  );
  return { service, prisma, crypto, events, provider, catalogueService };
}

describe('ProjectRegistryService', () => {
  describe('connect (generate)', () => {
    it('creates the registry account, stores the credential encrypted, and returns the token once', async () => {
      const { service, prisma, crypto } = makeService();
      const result = await service.connect(
        'p1',
        { mode: 'generate', email: 'owner@example.com' },
        'actor1',
      );
      expect(prisma.registryAccount.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            name: 'owner.example.com',
            source: 'GENERATED',
          }),
        }),
      );
      // The credential is stored encrypted — never in the clear.
      expect(crypto.encrypt).toHaveBeenCalled();
      // The token is the thing that leaves.
      expect(result.registryToken).toBe('minted.token');
      // And connecting assigned nothing: no assignments exist.
      expect(result).not.toHaveProperty('assignments');
    });
  });

  describe('connect (existing)', () => {
    it('only a sign-in the registry accepted connects', async () => {
      const { service } = makeService({
        provision: async () => ({ ok: false, rejected: true, error: 'bad' }),
      });
      await expect(
        service.connect('p1', { mode: 'connect', email: 'owner@example.com', password: 'nope' }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('a registry that does not answer is not a connection', async () => {
      const { service } = makeService({
        provision: async () => ({ ok: false, error: 'did not answer' }),
      });
      await expect(
        service.connect('p1', { mode: 'connect', email: 'owner@example.com', password: 'x' }),
      ).rejects.toMatchObject({ status: 503 });
    });

    it('an account the registry already knows and the platform does not manage is a conflict, not a guess', async () => {
      const { service } = makeService({
        provision: async () => ({ ok: false, alreadyRegistered: true }),
      });
      await expect(
        service.connect('p1', { mode: 'generate', email: 'owner@example.com' }),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('connects on a username alone — the registry signs in on the name, the email is optional', async () => {
      const { service, prisma } = makeService();
      await service.connect(
        'p1',
        { mode: 'connect', name: 'mkid095', password: 'the-registry-password' },
        'actor1',
      );
      // The account row is the username; no email is recorded (the owner gave none).
      expect(prisma.registryAccount.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ name: 'mkid095', email: null, source: 'CONNECTED' }),
        }),
      );
    });

    it('a typed username wins over the email mapping when both are given', async () => {
      const { service, prisma } = makeService();
      await service.connect(
        'p1',
        { mode: 'connect', name: 'publisher', email: 'owner@example.com', password: 'pw' },
        'actor1',
      );
      expect(prisma.registryAccount.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ name: 'publisher', email: 'owner@example.com' }),
        }),
      );
    });

    it('nothing to sign in as: a username and an email are both required, in one form or the other', async () => {
      const { service } = makeService();
      await expect(
        service.connect('p1', { mode: 'connect', password: 'pw' }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('disconnect', () => {
    it('a generated account with no other user is revoked and removed; the result is said truthfully', async () => {
      const account: AccountRow = {
        id: 'a1',
        name: 'owner.example.com',
        source: 'GENERATED',
        credentialEnc: 'enc:x',
      };
      const connection: any = {
        id: 'c1',
        projectId: 'p1',
        registryAccountId: 'a1',
        state: 'VERIFIED',
        account,
      };
      const { service, prisma } = makeService({
        accounts: [account],
        connections: [connection],
      });
      const result = await service.disconnect('p1', 'c1', 'actor1');
      expect(prisma.registryAccount.delete).toHaveBeenCalled();
      expect(result.revoked).toBe(true);
    });

    it('an owner-connected account keeps its registry user; the project just stops using it', async () => {
      const account: AccountRow = { id: 'a1', name: 'owner.example.com', source: 'CONNECTED' };
      const connection: any = {
        id: 'c1',
        projectId: 'p1',
        registryAccountId: 'a1',
        state: 'VERIFIED',
        account,
      };
      const { service, prisma, provider } = makeService({
        accounts: [account],
        connections: [connection],
      });
      const result = await service.disconnect('p1', 'c1');
      expect(provider.revoke).not.toHaveBeenCalled();
      expect(prisma.registryAccount.delete).not.toHaveBeenCalled();
      expect(result.revoked).toBe('user-side-only');
    });

    it('a connection on another project is not found on this one', async () => {
      const { service } = makeService();
      await expect(service.disconnect('p1', 'missing')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('assign / unassign', () => {
    let fetchSpy: jest.SpyInstance;
    beforeEach(() => {
      // The version lookup is a registry read: the tests do not reach it.
      fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockRejectedValue(new Error('no network in the test'));
    });
    afterEach(() => fetchSpy.mockRestore());

    it('assigning a package records the choice; the registry is not told anything', async () => {
      const { service, prisma, provider } = makeService({
        connections: [
          {
            id: 'c1',
            projectId: 'p1',
            registryAccountId: 'a1',
            state: 'VERIFIED',
            account: { id: 'a1', name: 'owner.example.com' },
          },
        ],
      });
      await service.assign(
        'p1',
        { packageName: '@soostori/payments', versionRange: '^0.1.0' },
        'actor1',
      );
      expect(prisma.projectPackageAssignment.upsert).toHaveBeenCalled();
      expect(provider.provision).not.toHaveBeenCalled();
    });

    it('unassigning removes the choice; the registry keeps the package', async () => {
      const { service, prisma } = makeService({
        assignments: [
          {
            id: 'as1',
            projectId: 'p1',
            packageName: '@soostori/payments',
            installedVersion: null,
            latestVersion: '0.1.3',
            syncState: 'UP_TO_DATE',
          },
        ],
      });
      const result = await service.unassign('p1', '@soostori/payments');
      expect(prisma.projectPackageAssignment.delete).toHaveBeenCalledWith({
        where: { id: 'as1' },
      });
      expect(result.unassigned).toBe(true);
    });
  });

  describe('catalogue', () => {
    it('marks the project’s choices on the registry’s holdings', async () => {
      const { service } = makeService({
        assignments: [
          {
            id: 'as1',
            projectId: 'p1',
            packageName: '@soostori/payments',
            installedVersion: '0.1.0',
            latestVersion: '0.1.3',
            syncState: 'UPDATE_AVAILABLE',
          },
        ],
        cataloguePackages: [
          { name: '@soostori/payments', version: '0.1.3', description: 'Money' },
          { name: '@soostori/core', version: '0.2.6' },
        ],
      });
      const result: any = await service.catalogue('p1');
      const payments = result.packages.find(
        (p: any) => p.name === '@soostori/payments',
      );
      const core = result.packages.find((p: any) => p.name === '@soostori/core');
      expect(payments.assigned).toBe(true);
      expect(payments.installedVersion).toBe('0.1.0');
      expect(core.assigned).toBe(false);
    });

    it('an unreachable registry is reported as unreachable, not empty', async () => {
      const { service, catalogueService } = makeService();
      catalogueService.catalogue.mockResolvedValue({
        registryUrl: 'https://registry.example.com',
        tokenUrl: 'x',
        packages: [],
        reachable: false,
      });
      const result: any = await service.catalogue('p1');
      expect(result.reachable).toBe(false);
      expect(result.note).toMatch(/did not answer/);
    });
  });

  describe('verify', () => {
    it('a credential that no longer opens the account is degraded, said plainly', async () => {
      const account: AccountRow = {
        id: 'a1',
        name: 'owner.example.com',
        source: 'CONNECTED',
        credentialEnc: 'enc:saved',
      };
      const connection: any = {
        id: 'c1',
        projectId: 'p1',
        registryAccountId: 'a1',
        state: 'VERIFIED',
        account,
      };
      const { service, prisma } = makeService({
        accounts: [account],
        connections: [connection],
        provision: async () => ({ ok: false, rejected: true, error: 'reset out of band' }),
      });
      const result: any = await service.verify('p1', 'c1');
      expect(result.verified).toBe(false);
      expect(result.reason).toMatch(/no longer accepts/);
      expect(prisma.projectRegistryConnection.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'c1' },
          data: expect.objectContaining({ state: 'DEGRADED' }),
        }),
      );
    });
  });
});
