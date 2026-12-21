import { EmailActivationService } from './email-activation.service';

/**
 * The activation state machine, driven through its public steps.
 *
 * The whole point of persisting it: each step advances only from its own
 * prior state, so the same input twice is a no-op and a restart resumes.
 */
function makeService(options: {
  run?: Record<string, unknown>;
  ed?: Record<string, unknown>;
}) {
  const row: Record<string, unknown> = {
    id: 'run-1',
    domainId: 'ed-1',
    projectId: 'p1',
    state: 'DISCOVERING',
    resources: {},
    targetUserEmail: 'you@gmail.com',
    ...options.run,
  };
  const ed = options.ed ?? { id: 'ed-1', projectId: 'p1', domain: 'acme.com', status: 'PENDING' };
  const prisma = {
    emailActivationRun: {
      findFirst: jest.fn(async () => row),
      findUnique: jest.fn(async () => row),
      create: jest.fn(async () => row),
      update: jest.fn(async (arg: { where: { id: string }; data: Record<string, unknown> }) => {
        Object.assign(row, arg.data);
        return row;
      }),
    },
    emailDomain: {
      findFirst: jest.fn(async () => ed),
      update: jest.fn(async () => ({ ...ed })),
    },
    domain: { findFirst: jest.fn(async () => ({ id: 'd-ledger' })) },
    emailMailbox: {
      findFirst: jest.fn(async () => ({ id: 'mb', domainId: ed.id, localPart: 'test', stalwartAccountId: null })),
      upsert: jest.fn(async () => ({ id: 'mb' })),
    },
    emailMessage: { findUnique: jest.fn(async () => null) },
  };
  const mailDns = {
    verifyEmailDns: jest.fn(async () => ({ dkim: true, spf: true, dmarc: true, mx: true, mxActualHost: 'mail.acme.com', dkimNames: [], unverifiable: false })),
    setupEmailDns: jest.fn(async () => ({})),
  };
  const engine = {
    providerFor: jest.fn(async () => ({ getZoneId: jest.fn(async () => 'zone-1') })),
    inventory: jest.fn(async () => ({ domain: 'acme.com', provider: true, zoneId: 'zone-1', records: [], fingerprint: { records: [] } })),
    plan: jest.fn(async () => ({ domain: 'acme.com', zoneId: 'zone-1', provider: true, changes: [], warnings: [], fingerprint: { records: [] } })),
    apply: jest.fn(async () => ({ applied: 5, skipped: 0, errors: [], perRecord: [] })),
    adopt: jest.fn(async () => ({ adopted: 0, already: 0, preserved: 0, errors: [] })),
    normalizeMxSet: jest.fn(async () => ({ removed: [], kept: ['mail.acme.com'], skipped: false, warnings: [] })),
    release: jest.fn(async () => ({ restored: 0, removed: 0, skipped: 0, errors: [] })),
  };
  const stalwartAccount = {
    createAccount: jest.fn(async () => ({ id: 'acct-1', name: 'test@acme.com' })),
    listAccounts: jest.fn(async () => [{ id: 'acct-1', name: 'test@acme.com', status: 'active' }]),
  };
  const smtp = { send: jest.fn(async () => ({ messageId: 'msg-1', accepted: ['you@gmail.com'], status: 'QUEUED' })) };
  const dkimService = { listDkimRecords: jest.fn(async () => []) };
  const platformMail = { check: jest.fn(async () => ({ status: 'up', latencyMs: 5 })) };
  const config = { get: jest.fn((k: string) => (k === 'PLATFORM_DOMAIN' ? 'fidscript.com' : k === 'SERVER_IP' ? '203.0.113.9' : '')) };
  const eventService = { emit: jest.fn(async () => undefined) };
  const service = new EmailActivationService(
    prisma as never,
    eventService as never,
    mailDns as never,
    engine as never,
    stalwartAccount as never,
    dkimService as never,
    smtp as never,
    platformMail as never,
    config as never,
  );
  return { service, prisma, row, ed, mailDns, engine, smtp, stalwartAccount };
}

describe('EmailActivationService', () => {
  it('start lands in the confirmation step', async () => {
    const { service, prisma } = makeService({});
    const view = await service.start('p1', 'ed-1', 'you@gmail.com');
    expect(view!.state).toBe('AWAITING_CONFIRMATION');
    expect(prisma.emailActivationRun.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ state: 'AWAITING_CONFIRMATION' }) }),
    );
  });

  it('confirm writes through the engine and starts the propagation wait', async () => {
    const { service, engine } = makeService({
      run: { id: 'run-1', domainId: 'ed-1', projectId: 'p1', state: 'AWAITING_CONFIRMATION', resources: {}, targetUserEmail: 'you@gmail.com' },
    });
    const view = await service.confirm('p1', 'ed-1');
    expect(engine.adopt).toHaveBeenCalled();
    expect(engine.apply).toHaveBeenCalled();
    expect(view!.state).toBe('WAITING_FOR_PROPAGATION');
  });

  it('a tick with all DNS verified runs to the verification-mail step', async () => {
    const { service, smtp, stalwartAccount } = makeService({
      run: { id: 'run-1', domainId: 'ed-1', projectId: 'p1', state: 'WAITING_FOR_PROPAGATION', resources: {}, targetUserEmail: 'you@gmail.com' },
    });
    await service.tick('run-1');
    // The mailbox is provisioned and the verification mail is submitted.
    expect(stalwartAccount.createAccount).toHaveBeenCalled();
    expect(smtp.send).toHaveBeenCalledWith(
      'p1',
      expect.objectContaining({ from: 'test@acme.com', to: 'you@gmail.com' }),
      undefined,
      { enforceActive: false },
    );
  });

  it('confirming receipt settles the run and the domain', async () => {
    const { service, prisma } = makeService({
      run: { id: 'run-1', domainId: 'ed-1', projectId: 'p1', state: 'AWAITING_USER_CONFIRMATION', resources: {}, targetUserEmail: 'you@gmail.com' },
    });
    const view = await service.confirmReceivedForDomain('p1', 'ed-1');
    expect(view!.state).toBe('ACTIVE');
    expect(prisma.emailDomain.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'ACTIVE' }) }),
    );
  });

  it('confirming receipt from the wrong state is refused', async () => {
    const { service } = makeService({
      run: { id: 'run-1', domainId: 'ed-1', projectId: 'p1', state: 'WAITING_FOR_PROPAGATION', resources: {}, targetUserEmail: 'you@gmail.com' },
    });
    await expect(service.confirmReceivedForDomain('p1', 'ed-1')).rejects.toThrow();
  });
});
