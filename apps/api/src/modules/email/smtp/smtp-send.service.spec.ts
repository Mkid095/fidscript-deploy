/**
 * P0 send-path security: a project may only send as addresses on domains it
 * owns. These tests pin the boundary so a regression that reopens the
 * cross-tenant DKIM-signed spoofing (or lets a non-ACTIVE external sender
 * through) is caught at the unit level.
 */
import { SmtpSendService } from './smtp-send.service';
import { SmtpSendPrecheckService } from './smtp-send-precheck.service';
import { SendEmailDto } from '@/modules/email/dto/send-email.dto';

const baseDto = (over: Partial<SendEmailDto> = {}): SendEmailDto =>
  Object.assign(new SendEmailDto(), { to: 'rcpt@example.com', subject: 'hi', ...over });

function make() {
  const env: Record<string, unknown> = {
    SMTP_FROM: 'admin@fidscript.com',
    EMAIL_RETURN_PATH: 'postmaster@fidscript.com',
    SERVER_IP: '72.61.89.110',
  };
  const prisma: any = {
    project: { findUnique: jest.fn(async () => ({ id: 'p1' })) },
    emailDomain: { findFirst: jest.fn() },
    senderIdentity: { findFirst: jest.fn(async () => null) },
    emailSuppression: { findFirst: jest.fn(async () => null) },
    emailMessage: { create: jest.fn(async () => ({ id: 'm1' })) },
  };
  const rateLimit: any = { checkAll: jest.fn(async () => ({ allowed: true })), recordUsage: jest.fn(async () => {}) };
  const reputation: any = { checkDomain: jest.fn(async () => ({ allowed: true })) };
  const abuse: any = { onSend: jest.fn(async () => {}) };
  const sendQueue: any = { enqueue: jest.fn(async () => ({ seq: 1 })) };
  const eventService: any = { emit: jest.fn(async () => {}) };
  const configService: any = {
    get: jest.fn((k: string, def?: unknown) => (k in env ? env[k] : def)),
  };
  const precheck = new SmtpSendPrecheckService(prisma);
  const service = new SmtpSendService(
    prisma, configService, eventService, rateLimit, reputation, abuse, sendQueue, precheck,
  );
  return { prisma, reputation, sendQueue, service };
}

describe('SmtpSendService — cross-tenant ownership boundary', () => {
  it('rejects a From on a domain the project does not own (403) and never enqueues', async () => {
    const { service, prisma, sendQueue } = make();
    prisma.emailDomain.findFirst.mockResolvedValue(null); // foreign domain

    await expect(service.send('p1', baseDto({ from: 'ceo@foreign.com' }), '1.2.3.4'))
      .rejects.toThrow('not owned by this project');
    expect(sendQueue.enqueue).not.toHaveBeenCalled();
  });

  it('rejects a From on a non-ACTIVE domain on the external (default) path', async () => {
    const { service, prisma, sendQueue } = make();
    prisma.emailDomain.findFirst.mockResolvedValue({ id: 'ed1', status: 'VERIFIED', domain: 'acme.com' });

    await expect(service.send('p1', baseDto({ from: 'info@acme.com' }))).rejects.toThrow('ACTIVE');
    expect(sendQueue.enqueue).not.toHaveBeenCalled();
  });

  it('allows a From on an owned, ACTIVE domain and enqueues the pinned return-path', async () => {
    const { service, prisma, reputation, sendQueue } = make();
    prisma.emailDomain.findFirst.mockResolvedValue({ id: 'ed1', status: 'ACTIVE', domain: 'acme.com' });

    await service.send('p1', baseDto({ from: 'info@acme.com' }));

    // Reputation is consulted on the owned domain.
    expect(reputation.checkDomain).toHaveBeenCalledWith('ed1', 'p1');
    expect(sendQueue.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        from: 'info@acme.com', to: 'rcpt@example.com',
        returnPath: 'postmaster@fidscript.com', senderDomainId: 'ed1',
      }),
    );
  });

  it('lets internal automation (enforceActive:false) send on a VERIFIED owned domain', async () => {
    const { service, prisma, sendQueue } = make();
    prisma.emailDomain.findFirst.mockResolvedValue({ id: 'ed1', status: 'VERIFIED', domain: 'acme.com' });

    await service.send('p1', baseDto({ from: 'info@acme.com' }), undefined, { enforceActive: false });
    expect(sendQueue.enqueue).toHaveBeenCalled();
  });

  it('omits From -> the un-gated platform default sender is used (no ownership lookup)', async () => {
    const { service, prisma, sendQueue } = make();

    await service.send('p1', baseDto());

    expect(prisma.emailDomain.findFirst).not.toHaveBeenCalled();
    expect(sendQueue.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ from: 'admin@fidscript.com' }),
    );
  });

  it('still enforces suppression on the owned domain even when the send is otherwise valid', async () => {
    const { service, prisma, sendQueue } = make();
    prisma.emailDomain.findFirst.mockResolvedValue({ id: 'ed1', status: 'ACTIVE', domain: 'acme.com' });
    prisma.emailSuppression.findFirst.mockResolvedValue({ email: 'rcpt@example.com', reason: 'BOUNCE' });

    await expect(service.send('p1', baseDto({ from: 'info@acme.com' }))).rejects.toThrow('suppressed');
    expect(sendQueue.enqueue).not.toHaveBeenCalled();
  });
});
