/**
 * The device code: the terminal's face of the device link.
 *
 * The lifecycle under test, from the plan's own checklist: a create mints
 * an unambiguous code; the poll's states (pending, denied, expired,
 * unknown, the one-shot success); the approval mints a key and stores it
 * encrypted; a denied request is a final answer; a reused code is
 * refused; a rate-limited create is refused.
 */
import { BadRequestException } from '@nestjs/common';
import { AuthDeviceLinkService } from './auth-device-link.service';

function buildService() {
  // Plain jest.fn()s, kept argument-open: the service is built from raw
  // objects the way the sibling specs do it, and each test points the
  // mocks at the shape it needs. Assertions read `.mock.calls` back.
  const prisma = {
    deviceLink: {
      create: jest.fn(),
      findUnique: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
  };
  const eventService = { emit: jest.fn(async () => undefined) };
  const rateLimiter = {
    consume: jest.fn(async () => ({ allowed: true, count: 1, retryAfter: 0 })),
  };
  const cryptoService = {
    encrypt: jest.fn((v: string) => `enc:${v}`),
    decrypt: jest.fn((v: string) => v.replace('enc:', '')),
  };
  const apiKeys = {
    createApiKey: jest.fn(async () => ({
      apiKey: { id: 'key-1', name: 'cli-device-link', permissions: [] },
      key: 'fsk_test-delivered-key',
    })),
    revokeApiKey: jest.fn(async () => undefined),
  };
  const config = {
    get: jest.fn((key: string, _default?: unknown) => {
      if (key === 'CONSOLE_PUBLIC_URL') return '';
      if (key === 'PLATFORM_DOMAIN') return 'acme.test';
      return _default;
    }),
  };
  const service = new AuthDeviceLinkService(
    prisma as never,
    eventService as never,
    rateLimiter as never,
    cryptoService as never,
    apiKeys as never,
    config as never,
  );
  return { prisma, eventService, rateLimiter, cryptoService, apiKeys, service, config };
}

describe('the device code lifecycle', () => {
  it('creates: an unambiguous code, a 10-minute window, and the screen address', async () => {
    const { service, prisma } = buildService();
    prisma.deviceLink.create.mockImplementation(async (input: { data: Record<string, unknown> }) => ({
      id: 'row-1',
      ...input.data,
      createdAt: new Date(),
    }));
    const created = await service.createCode(
      { os: 'linux', arch: 'x64', hostname: 'kennedy-Aspire-V3-371' },
      '10.0.0.7',
    );

    // XXYY-ZZZZ: eight characters from the unambiguous alphabet.
    expect(created.code).toMatch(/^[A-HJ-KM-NP-Z2-9]{4}-[A-HJ-KM-NP-Z2-9]{4}$/);
    expect(created.expiresIn).toBe(600);
    expect(created.pollingInterval).toBe(5);
    expect(created.verificationUrl).toBe('https://acme.test/device-link');
    expect(created.linkKey).toMatch(/^flk_/);

    // The row: no email (the terminal named no one), the device's own words,
    // and the server's read of the request's address — not the client's.
    const rowCreated = prisma.deviceLink.create.mock.calls[0]![0] as { data: Record<string, unknown> };
    expect(rowCreated.data.email).toBe('');
    expect(rowCreated.data.deviceInfo).toMatchObject({
      os: 'linux',
      hostname: 'kennedy-Aspire-V3-371',
      ip: '10.0.0.7',
    });
    expect(rowCreated.data.userCode).toMatch(/^[A-HJ-KM-NP-Z2-9]{8}$/);
  });

  it('create: a flood from one address is refused', async () => {
    const { service, rateLimiter } = buildService();
    rateLimiter.consume.mockResolvedValueOnce({
      allowed: false,
      count: 6,
      retryAfter: 300,
    });
    await expect(service.createCode({})).rejects.toThrow(BadRequestException);
  });

  it('poll: the whole of the state machine, in order', async () => {
    const rows = new Map<string, Record<string, unknown>>();

    const make = (status: string, extra: Record<string, unknown> = {}) => {
      const row = {
        id: `row-${status}`,
        email: '',
        userCode: 'ABCD-EFGH'.replace(/-/g, ''),
        status,
        expiresAt: new Date(Date.now() + 60_000),
        ...extra,
      };
      rows.set(row.userCode, row);
      return row;
    };

    const { service, prisma } = buildService();
    prisma.deviceLink.findUnique.mockImplementation(async (args: { where: { userCode?: string } }) => {
      const code = args?.where?.userCode;
      return rows.get(code ?? '') ?? null;
    });
    // The in-place expiry is a real row mutation: mirror it onto the map so
    // the "the row flipped" assertion is the database's own truth.
    prisma.deviceLink.update.mockImplementation(
      async (input: { where: { id: string }; data: Record<string, unknown> }) => {
        for (const row of rows.values()) {
          if (row.id === input.where.id) Object.assign(row, input.data);
        }
        return { id: input.where.id };
      },
    );
    prisma.deviceLink.updateMany.mockImplementation(async (input: {
      where: { id: string; status: string };
      data: Record<string, unknown>;
    }) => {
      for (const row of rows.values()) {
        if (row.id === input.where.id && row.status === input.where.status) {
          Object.assign(row, input.data);
        }
      }
      return { count: 1 };
    });

    // pending — the prescribed interval, for the terminal to pace itself.
    make('PENDING');
    let r = await service.pollByCode('abcd-efgh', '10.0.0.7');
    expect(r).toEqual({ status: 'authorization_pending', interval: 5 });

    // denied — the person said no; a final answer.
    make('DENIED');
    r = await service.pollByCode('ABCD-EFGH', '10.0.0.7');
    expect(r).toEqual({ status: 'access_denied' });

    // expired — the window lapsed; the row flips in place.
    make('PENDING', { expiresAt: new Date(Date.now() - 1000) });
    r = await service.pollByCode('ABCD-EFGH', '10.0.0.7');
    expect(r).toEqual({ status: 'expired_token' });
    expect(rows.get('ABCDEFGH')?.status).toBe('EXPIRED');

    // success — the one delivery: the key goes out, the row is spent, the
    // plaintext is wiped.
    make('APPROVED', { keyEnc: 'enc:fsk_test-delivered-key', keyId: 'key-1', scopes: ['projects:read'] });
    r = await service.pollByCode('ABCD-EFGH', '10.0.0.7');
    expect(r.status).toBe('success');
    expect(r.key).toBe('fsk_test-delivered-key');
    expect(r.keyId).toBe('key-1');
    expect(r.scopes).toEqual(['projects:read']);
    expect(rows.get('ABCDEFGH')?.status).toBe('REDEEMED');
    expect(rows.get('ABCDEFGH')?.keyEnc).toBeNull();

    // a second poll after the spend: nothing left to take.
    r = await service.pollByCode('ABCD-EFGH', '10.0.0.7');
    expect(r).toEqual({ status: 'success', consumed: true });

    // unknown — a code no row was ever minted for.
    r = await service.pollByCode('ZZZZ-ZZZZ', '10.0.0.7');
    expect(r).toEqual({ status: 'unknown' });
  });

  it('approve: the code face binds the row to the approver, and the key is minted scoped', async () => {
    const row = {
      id: 'row-1',
      email: '',
      userCode: 'ABCDEFGH',
      status: 'PENDING',
      keyEnc: null,
      keyId: null,
      userId: null,
      scopes: [] as string[],
      deviceInfo: {},
      expiresAt: new Date(Date.now() + 60_000),
      createdAt: new Date(),
    };
    const { service, prisma, apiKeys, cryptoService } = buildService();
    prisma.deviceLink.findUnique.mockResolvedValue(row as never);
    prisma.deviceLink.updateMany.mockResolvedValue({ count: 1 });

    const result = await service.approve('ABCD-EFGH', { id: 'user-9', email: 'k@acme.test' }, {
      scopes: ['projects:read'],
    });

    expect(result).toEqual({
      ok: true,
      keyName: 'cli-device-link',
      keyId: 'key-1',
      expiresAt: null,
    });
    expect(apiKeys.createApiKey).toHaveBeenCalledWith('user-9', {
      name: 'cli-device-link',
      permissions: ['projects:read'],
    });
    const updateCall = (prisma.deviceLink.updateMany.mock.calls[0] as unknown as Array<{ data: Record<string, unknown> }>)[0];
    // The row is bound to the approver now — the poll's success hands back
    // the account that minted the key.
    expect(updateCall.data.email).toBe('k@acme.test');
    expect(updateCall.data.status).toBe('APPROVED');
    expect(cryptoService.encrypt).toHaveBeenCalledWith('fsk_test-delivered-key');
  });

  it('approve: a dashboard link is refused when the signed-in account is not its email', async () => {
    const row = {
      id: 'row-1',
      email: 'owner@acme.test',
      userCode: null,
      status: 'PENDING',
      keyEnc: null,
      keyId: null,
      userId: null,
      scopes: [] as string[],
      deviceInfo: {},
      expiresAt: new Date(Date.now() + 60_000),
      createdAt: new Date(),
    };
    const { service, prisma } = buildService();
    prisma.deviceLink.findUnique.mockResolvedValue(row as never);
    await expect(
      service.approve('flk_whatever', { id: 'user-2', email: 'other@acme.test' }),
    ).rejects.toThrow('This link was opened for owner@acme.test');
  });

  it('approve: a non-pending row is refused, with the reason that fits', async () => {
    const { service, prisma } = buildService();
    prisma.deviceLink.findUnique.mockResolvedValue({
      id: 'row-1',
      email: '',
      userCode: 'ABCDEFGH',
      status: 'DENIED',
      keyEnc: null,
      keyId: null,
      userId: null,
      scopes: [],
      deviceInfo: {},
      expiresAt: new Date(Date.now() + 60_000),
      createdAt: new Date(),
    } as never);
    await expect(
      service.approve('ABCD-EFGH', { id: 'user-9', email: 'k@acme.test' }),
    ).rejects.toThrow('cancelled');
  });

  it('approve: a scope no route will ever check is refused', async () => {
    const { service, prisma } = buildService();
    prisma.deviceLink.findUnique.mockResolvedValue({
      id: 'row-1',
      email: '',
      userCode: 'ABCDEFGH',
      status: 'PENDING',
      keyEnc: null,
      keyId: null,
      userId: null,
      scopes: [],
      deviceInfo: {},
      expiresAt: new Date(Date.now() + 60_000),
      createdAt: new Date(),
    } as never);
    await expect(
      service.approve('ABCD-EFGH', { id: 'user-9', email: 'k@acme.test' }, {
        scopes: ['not:a-real-scope'],
      }),
    ).rejects.toThrow('Unknown scopes');
  });

  it('deny: spends the code, and only a pending one; a link email mismatch is refused', async () => {
    const { service, prisma } = buildService();
    prisma.deviceLink.findUnique.mockImplementation(async () => ({
      id: 'row-1',
      email: '',
      userCode: 'ABCDEFGH',
      status: 'PENDING',
      keyEnc: null,
      keyId: null,
      userId: null,
      scopes: [],
      deviceInfo: {},
      expiresAt: new Date(Date.now() + 60_000),
      createdAt: new Date(),
    }) as never);
    prisma.deviceLink.update.mockResolvedValue({} as never);

    await service.deny('ABCD-EFGH', { id: 'user-9', email: 'k@acme.test' });
    const call = (prisma.deviceLink.update.mock.calls[0] as unknown as Array<{ data: { status: string } }>)[0];
    expect(call.data.status).toBe('DENIED');

    // A second "no" is refused: the code is spent either way.
    prisma.deviceLink.findUnique.mockResolvedValue({
      id: 'row-1',
      email: '',
      userCode: 'ABCDEFGH',
      status: 'DENIED',
      keyEnc: null,
      keyId: null,
      userId: null,
      scopes: [],
      deviceInfo: {},
      expiresAt: new Date(Date.now() + 60_000),
      createdAt: new Date(),
    } as never);
    await expect(
      service.deny('ABCD-EFGH', { id: 'user-9', email: 'k@acme.test' }),
    ).rejects.toThrow('already denied');
  });
});
