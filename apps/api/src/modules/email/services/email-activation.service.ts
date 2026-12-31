import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '@/prisma/prisma.service';
import { EventService } from '@/modules/events/event.service';
import { ConfigService } from '@nestjs/config';
import { MailDnsService } from '@/modules/email/dns/mail-dns.service';
import { DnsEngineService } from '@/modules/domains/dns/dns-engine.service';
import { fidscriptEmailRecords, DnsRequirementContext } from '@/modules/domains/dns/dns-requirements';
import { fingerprintZone } from '@/modules/domains/dns/foreign-detector';
import { StalwartAccountService } from '@/modules/email/stalwart/stalwart-account.service';
import { DkimService } from '@/modules/email/dns/dkim.service';
import { SmtpSendService } from '@/modules/email/smtp/smtp-send.service';
import { PlatformMailService } from '@/modules/email/platform-mail.service';

/**
 * The self-hosted webmail activation workflow, as a persisted state machine.
 *
 * A run is one attempt to take a domain from "unconfigured" to "a working
 * Fidscript mailbox". Every step is idempotent and recorded on the run row,
 * so a page refresh, browser close or API/worker restart resumes where it
 * stopped instead of starting over. The in-flight state lives on the run;
 * the settled end-state (EmailDomain.status) is what mailbox creation gates
 * on.
 *
 * The wizard never clobbers external mail: it discovers what is there,
 * asks for confirmation before switching routing, and only then writes the
 * platform's records through the shared engine (so a later deprovision puts
 * the customer's originals back).
 */

export type ActivationState =
  | 'DISCOVERING'
  | 'AWAITING_CONFIRMATION'
  | 'CONFIGURING_DNS'
  | 'WAITING_FOR_PROPAGATION'
  | 'VERIFYING_DNS'
  | 'VERIFYING_MAIL_SERVICES'
  | 'PROVISIONING_TEST_MAILBOX'
  | 'SENDING_VERIFICATION'
  | 'AWAITING_USER_CONFIRMATION'
  | 'ACTIVE'
  | 'FAILED'
  | 'ACTION_REQUIRED';

const TERMINAL: ActivationState[] = ['ACTIVE', 'FAILED', 'ACTION_REQUIRED'];
// How long to wait between propagation re-checks, and how long until "DNS
// will not appear" becomes an actionable error rather than a countdown.
const PROPAGATION_RETRY_MS = 30_000;
const PROPAGATION_GIVEUP_MS = 20 * 60_000;

@Injectable()
export class EmailActivationService {
  private readonly logger = new Logger(EmailActivationService.name);

  constructor(
    private prisma: PrismaService,
    private eventService: EventService,
    private mailDns: MailDnsService,
    private engine: DnsEngineService,
    private stalwartAccount: StalwartAccountService,
    private dkimService: DkimService,
    private smtp: SmtpSendService,
    private platformMail: PlatformMailService,
    private config: ConfigService,
  ) {}

  private platformDomain(): string {
    return this.config.get<string>('PLATFORM_DOMAIN', 'apps.local');
  }

  // ── lifecycle ──────────────────────────────────────────────────────────────

  /**
   * Begin (or resume) activation for a domain. Reads the zone, detects what
   * already stands there, and lands in AWAITING_CONFIRMATION with the
   * proposed records and any foreign ones that would be replaced.
   */
  async start(projectId: string, emailDomainId: string, targetUserEmail: string) {
    const ed = await this.prisma.emailDomain.findFirst({
      where: { id: emailDomainId, projectId },
    });
    if (!ed) throw new NotFoundException('Email domain not found');

    // The deployment Domain row is the ledger owner the engine tracks.
    const ledgerDomain = await this.prisma.domain.findFirst({
      where: { projectId, domain: ed.domain },
      select: { id: true },
    });

    let run = await this.prisma.emailActivationRun.findFirst({
      where: { domainId: ed.id, state: { notIn: TERMINAL } },
    });
    if (!run) {
      run = await this.prisma.emailActivationRun.create({
        data: {
          domainId: ed.id,
          projectId,
          state: 'DISCOVERING',
          targetUserEmail,
          resources: {},
        },
      });
    }

    const inventory = await this.engine.inventory(projectId, ed.domain, ledgerDomain?.id);
    const ctx = await this.requirementsContext(projectId, ed.domain);

    // Which foreign platform, if any, is the site pointing at — the notice
    // names it so the user knows what is being kept versus replaced.
    const fingerprint = fingerprintZone(inventory.records, {
      platformDomain: this.platformDomain(),
      serverIp: this.config.get<string>('SERVER_IP', ''),
      tracked: new Set<string>(),
    });

    const desired = fidscriptEmailRecords(ctx).records;
    const plan = await this.engine.plan(
      ledgerDomain?.id ?? '',
      projectId,
      ed.domain,
      desired,
    );
    const confirmations = plan.changes.filter((c) => c.requiresConfirmation);

    run = await this.prisma.emailActivationRun.update({
      where: { id: run.id },
      data: {
        state: 'AWAITING_CONFIRMATION',
        targetUserEmail,
        resources: {
          detectedWebsite: fingerprint.website ?? null,
          detectedEmail: fingerprint.email ?? null,
          confirmations: confirmations.map((c) => ({
            type: c.record.type,
            name: c.record.name,
            existing: c.existing.map((r) => r.content),
            reason: c.reason ?? 'Replaces a record Fidscript does not manage.',
          })),
        },
        nextCheckAt: null,
        lastError: null,
      },
    });

    return this.status(run.id);
  }

  /**
   * The user confirmed the switch: write the platform's mail records (tracked
   * + snapshotted through the engine) and normalise the apex MX. The work is
   * submitted; propagation is what the worker waits on next.
   */
  async confirm(projectId: string, emailDomainId: string) {
    const run = await this.activeRun(emailDomainId, projectId);
    if (run.state !== 'AWAITING_CONFIRMATION') {
      throw new BadRequestException(`Cannot confirm from state ${run.state}`);
    }
    const ed = await this.prisma.emailDomain.findFirst({ where: { id: emailDomainId, projectId } });
    if (!ed) throw new NotFoundException('Email domain not found');
    const ledgerDomain = await this.prisma.domain.findFirst({
      where: { projectId, domain: ed.domain },
      select: { id: true },
    });

    await this.transition(run.id, 'CONFIGURING_DNS');

    const ctx = await this.requirementsContext(projectId, ed.domain);
    const desired = fidscriptEmailRecords(ctx).records;
    let applied = 0;
    let errors: string[] = [];
    if (ledgerDomain) {
      // Import any legacy (untracked) records that already stand at their value
      // so the write below claims them on top of a snapshot, not beside one.
      await this.engine
        .adopt(ledgerDomain.id, projectId, ed.domain, desired)
        .catch(() => undefined);
      const outcome = await this.engine.apply(ledgerDomain.id, projectId, ed.domain, desired, {
        confirmed: true,
      });
      applied = outcome.applied;
      errors = outcome.errors;
      await this.engine
        .normalizeMxSet(ledgerDomain.id, projectId, ed.domain, `mail.${ed.domain}`, true)
        .catch(() => undefined);
    } else {
      // No ledger owner: fall back to the untracked writer so the records
      // still land, and say in the result that a re-check is needed.
      await this.mailDns.setupEmailDns(projectId, ed.domain, { confirmed: true });
      errors = ['No deployment domain to track against; records written but not tracked.'];
    }

    if (errors.length > 0 && applied === 0) {
      await this.transition(run.id, 'ACTION_REQUIRED', {
        lastError: errors.join('; '),
        lastStep: 'CONFIGURING_DNS',
      });
      return this.status(run.id);
    }

    await this.transition(run.id, 'WAITING_FOR_PROPAGATION', {
      lastStep: 'CONFIGURING_DNS',
      nextCheckAt: new Date(Date.now() + PROPAGATION_RETRY_MS),
      lastError: null,
    });
    return this.status(run.id);
  }

  /**
   * The worker's tick for a waiting run: re-verify the DNS, and when it is all
   * live, drive the run through service health → test mailbox → verification
   * mail → awaiting the user. Repeated calls are idempotent (each step only
   * advances from its specific prior state).
   */
  async tick(runId: string) {
    const run = await this.prisma.emailActivationRun.findUnique({ where: { id: runId } });
    if (!run) return;
    const ed = await this.prisma.emailDomain.findFirst({ where: { id: run.domainId, projectId: run.projectId } });
    if (!ed) {
      // The mail domain is gone — the run is dead, drop it.
      await this.prisma.emailActivationRun.update({
        where: { id: runId },
        data: { state: 'FAILED', lastError: 'Email domain no longer exists', nextCheckAt: null },
      });
      return;
    }

    if (run.state === 'WAITING_FOR_PROPAGATION' || run.state === 'VERIFYING_DNS') {
      // This poller's whole job is to catch the moment propagation lands — a
      // memoized answer would lag it, so check the zone live.
      const checks = await this.mailDns.verifyEmailDns(run.projectId, ed.domain, { fresh: true });
      const allOk = checks.dkim && checks.spf && checks.dmarc && checks.mx;
      const since = new Date(run.updatedAt).getTime();
      if (allOk) {
        await this.advanceAfterDns(run, ed);
      } else if (Date.now() - since > PROPAGATION_GIVEUP_MS && checks.unverifiable === false) {
        // Records were written but are not public after the expected window:
        // point at the specific record, not a countdown.
        await this.transition(run.id, 'ACTION_REQUIRED', {
          lastStep: 'VERIFYING_DNS',
          nextCheckAt: null,
          lastError: this.missingRecordMessage(checks),
        });
      } else {
        await this.transition(run.id, 'WAITING_FOR_PROPAGATION', {
          lastStep: 'VERIFYING_DNS',
          nextCheckAt: new Date(Date.now() + PROPAGATION_RETRY_MS),
        });
      }
      return;
    }
    if (run.state === 'VERIFYING_MAIL_SERVICES' || run.state === 'PROVISIONING_TEST_MAILBOX') {
      await this.advanceAfterDns(run, ed);
      return;
    }
    // Terminal / awaiting states are not advanced by the worker.
  }

  /** Drive a run that has passed DNS through services → mailbox → verification. */
  private async advanceAfterDns(
    run: { id: string; projectId: string; state: string; targetUserEmail?: string | null },
    ed: { id: string; domain: string },
  ) {
    if (run.state === 'WAITING_FOR_PROPAGATION') {
      await this.transition(run.id, 'VERIFYING_DNS');
    }
    // Mail services: the SMTP submission port must be reachable, otherwise
    // the test mailbox cannot be signed into. JMAP/webmail liveness rides on
    // the same Stalwart; a down server is a FAILED, not a silent "configured".
    const probe = await this.probeMailServices();
    if (!probe.smtp) {
      await this.transition(run.id, 'FAILED', {
        lastStep: 'VERIFYING_MAIL_SERVICES',
        lastError: 'The mail server is not reachable right now.',
        nextCheckAt: new Date(Date.now() + PROPAGATION_RETRY_MS),
      });
      return;
    }
    await this.transition(run.id, 'PROVISIONING_TEST_MAILBOX', { lastStep: 'VERIFYING_MAIL_SERVICES' });

    // The system test mailbox: idempotent, and marked so it is never treated
    // as a user mailbox. Provision the Stalwart account (so the address can
    // send), and keep the existing one when already present.
    const testAddress = `test@${ed.domain}`;
    const existingMb = await this.prisma.emailMailbox.findFirst({
      where: { domainId: ed.id, localPart: 'test' },
    });
    if (!existingMb?.stalwartAccountId) {
      await this.stalwartAccount
        .createAccount(testAddress, this.generatePassword(), 'Fidscript Verification')
        .catch(() => undefined);
      const after = await this.stalwartAccount
        .listAccounts()
        .then((all) => all.find((a) => a.name === testAddress))
        .catch(() => null);
      await this.prisma.emailMailbox.upsert({
        where: { domainId_localPart: { domainId: ed.id, localPart: 'test' } },
        create: {
          domainId: ed.id,
          localPart: 'test',
          name: 'Verification',
          purpose: 'verification',
          stalwartAccountId: after?.id ?? null,
        },
        update: {
          purpose: 'verification',
          ...(after?.id ? { stalwartAccountId: after.id } : {}),
        },
      });
    }
    await this.transition(run.id, 'SENDING_VERIFICATION', { lastStep: 'PROVISIONING_TEST_MAILBOX' });

    // The verification mail: from the new mailbox, to the user's own address.
    const runRow = await this.prisma.emailActivationRun.findUnique({ where: { id: run.id } });
    const recipient = runRow?.targetUserEmail || run.targetUserEmail;
    if (!recipient) {
      await this.transition(run.id, 'ACTION_REQUIRED', {
        lastStep: 'SENDING_VERIFICATION',
        lastError: 'No recipient address for the verification mail.',
      });
      return;
    }
    const sent = await this.smtp
      .send(run.projectId, {
        from: testAddress,
        to: recipient,
        subject: 'Your Fidscript Email domain is ready for testing',
        text: this.verificationBody(ed.domain, recipient),
      }, undefined, { enforceActive: false })
      .catch((err) => ({ error: err instanceof Error ? err.message : String(err) }) as {
        messageId?: string;
        error?: string;
      });
    if (sent.messageId) {
      await this.prisma.emailActivationRun.update({
        where: { id: run.id },
        data: {
          state: 'AWAITING_USER_CONFIRMATION',
          lastStep: 'SENDING_VERIFICATION',
          deliveryStatus: 'submitted',
          resources: {
            ...this.res(runRow ?? { resources: null }),
            testMailbox: testAddress,
            verificationMessageId: sent.messageId,
          },
        },
      });
    } else {
      await this.transition(run.id, 'ACTION_REQUIRED', {
        lastStep: 'SENDING_VERIFICATION',
        lastError: sent.error ?? 'Verification mail could not be submitted.',
      });
    }
  }

  /**
   * The user says they got the mail. That is the usability check; the honest
   * delivery state is whatever the mail infrastructure reported (submitted →
   * accepted → delivered, or bounced/deferred). We record both.
   */
  async confirmReceived(runId: string) {
    const run = await this.prisma.emailActivationRun.findUnique({ where: { id: runId } });
    if (!run) throw new NotFoundException('Activation run not found');
    if (run.state !== 'AWAITING_USER_CONFIRMATION') {
      throw new BadRequestException(`Cannot confirm receipt from state ${run.state}`);
    }
    // The message's own disposition, when we can read it, is the truth.
    const messageId = this.res(run).verificationMessageId;
    let delivery = run.deliveryStatus ?? 'unknown';
    if (messageId) {
      const msg = await this.prisma.emailMessage
        .findUnique({ where: { id: messageId } })
        .catch(() => null);
      if (msg) delivery = this.mapMessageStatus(msg.status as string);
    }
    await this.prisma.emailActivationRun.update({
      where: { id: runId },
      data: {
        state: 'ACTIVE',
        deliveryStatus: delivery,
        deliveredAt: new Date(),
        nextCheckAt: null,
        lastError: null,
      },
    });
    // Settle the domain: this is what unlocks mailbox/alias creation.
    await this.prisma.emailDomain
      .update({
        where: { id: run.domainId },
        data: { status: 'ACTIVE', verifiedAt: new Date() },
      })
      .catch(() => undefined);
    await this.eventService.emit('email.activated' as never, run.projectId, {
      domainId: run.domainId,
      delivery: delivery,
    }, {});
    return this.status(runId);
  }

  /** Resend the verification mail, rate-limited to one per minute per run. */
  async resend(runId: string) {
    const run = await this.prisma.emailActivationRun.findUnique({ where: { id: runId } });
    if (!run) throw new NotFoundException('Activation run not found');
    if (run.state !== 'AWAITING_USER_CONFIRMATION' && run.state !== 'SENDING_VERIFICATION') {
      throw new BadRequestException('Nothing to resend yet.');
    }
    const lastSent = this.res(run).lastResendAt as string | undefined;
    if (lastSent && Date.now() - new Date(lastSent).getTime() < 60_000) {
      throw new BadRequestException('Please wait a moment before resending.');
    }
    const ed = await this.prisma.emailDomain.findFirst({ where: { id: run.domainId } });
    if (!ed) throw new NotFoundException('Email domain not found');
    const testAddress = `test@${ed.domain}`;
    const recipient = run.targetUserEmail;
    if (!recipient) throw new BadRequestException('No recipient for the verification mail.');
    const sent = await this.smtp
      .send(run.projectId, {
        from: testAddress,
        to: recipient,
        subject: 'Your Fidscript Email domain is ready for testing',
        text: this.verificationBody(ed.domain, recipient),
      }, undefined, { enforceActive: false })
      .catch((err) => ({ error: err instanceof Error ? err.message : String(err) }) as {
        messageId?: string;
        error?: string;
      });
    if (!sent.messageId) {
      throw new BadRequestException(sent.error ?? 'Could not resend the verification mail.');
    }
    await this.prisma.emailActivationRun.update({
      where: { id: runId },
      data: {
        deliveryStatus: 'submitted',
        state: 'AWAITING_USER_CONFIRMATION',
        resources: {
          ...this.res(run),
          verificationMessageId: sent.messageId,
          lastResendAt: new Date().toISOString(),
        },
      },
    });
    return this.status(runId);
  }

  /** The console's read: the run, its checklist, delivery and next action. */
  async statusForDomain(projectId: string, emailDomainId: string) {
    const active = await this.prisma.emailActivationRun.findFirst({
      where: { domainId: emailDomainId, projectId, state: { notIn: TERMINAL } },
    });
    if (active) return this.status(active.id);
    const last = await this.prisma.emailActivationRun.findFirst({
      where: { domainId: emailDomainId, projectId },
      orderBy: { startedAt: 'desc' },
    });
    return last ? this.status(last.id) : null;
  }

  async status(runId: string) {
    const run = await this.prisma.emailActivationRun.findUnique({ where: { id: runId } });
    if (!run) return null;
    const ed = await this.prisma.emailDomain.findFirst({ where: { id: run.domainId } });
    const resources = this.res(run);
    return {
      id: run.id,
      domain: ed?.domain ?? null,
      state: run.state,
      targetUserEmail: run.targetUserEmail,
      deliveryStatus: run.deliveryStatus,
      detectedWebsite: resources.detectedWebsite ?? null,
      detectedEmail: resources.detectedEmail ?? null,
      confirmations: resources.confirmations ?? [],
      testMailbox: resources.testMailbox ?? null,
      lastError: run.lastError,
      nextCheckAt: run.nextCheckAt,
      updatedAt: run.updatedAt,
      active: !TERMINAL.includes(run.state as ActivationState),
    };
  }

  /** The current non-terminal run for a domain, if any. */
  currentRun(emailDomainId: string, projectId: string) {
    return this.prisma.emailActivationRun.findFirst({
      where: { domainId: emailDomainId, projectId, state: { notIn: TERMINAL } },
    });
  }

  /** Confirm receipt against the domain's active run. */
  async confirmReceivedForDomain(projectId: string, domainId: string) {
    const run = await this.activeRun(domainId, projectId);
    return this.confirmReceived(run.id);
  }

  /** Resend against the domain's current run (or its last non-terminal one). */
  async resendForDomain(projectId: string, domainId: string) {
    const run = await this.prisma.emailActivationRun.findFirst({
      where: {
        domainId,
        projectId,
        state: { in: ['AWAITING_USER_CONFIRMATION', 'SENDING_VERIFICATION', 'ACTION_REQUIRED'] },
      },
      orderBy: { startedAt: 'desc' },
    });
    if (!run) throw new NotFoundException('No activation to resend for this domain');
    return this.resend(run.id);
  }

  /** The raw run row, for the worker. */
  findById(runId: string) {
    return this.prisma.emailActivationRun.findUnique({ where: { id: runId } });
  }

  /**
   * Runs the worker should tick now: auto-progressing states whose next check
   * is due (or has no check set). User-input states are never auto-ticked —
   * they wait for the person, not the loop.
   */
  async dueRunIds(limit = 50): Promise<string[]> {
    const now = new Date();
    const autoStates = [
      'WAITING_FOR_PROPAGATION',
      'VERIFYING_DNS',
      'VERIFYING_MAIL_SERVICES',
      'PROVISIONING_TEST_MAILBOX',
      'SENDING_VERIFICATION',
    ];
    const runs = await this.prisma.emailActivationRun.findMany({
      where: {
        state: { in: autoStates },
        OR: [{ nextCheckAt: { lte: now } }, { nextCheckAt: null }],
      },
      select: { id: true },
      orderBy: { updatedAt: 'asc' },
      take: limit,
    });
    return runs.map((r) => r.id);
  }

  async activeRun(emailDomainId: string, projectId: string) {
    const run = await this.currentRun(emailDomainId, projectId);
    if (!run) throw new NotFoundException('No activation in progress for this domain');
    return run;
  }

  // ── helpers ────────────────────────────────────────────────────────────────

  /**
   * The run's working state. Stored as a JSON object; tolerated as a string
   * (older rows) too, so a schema change never blanks a live run.
   */
  private res(run: { resources: unknown }): Record<string, any> {
    const raw = run.resources;
    if (!raw) return {};
    if (typeof raw === 'string') {
      try {
        return JSON.parse(raw) || {};
      } catch {
        return {};
      }
    }
    return (raw as Record<string, any>) || {};
  }

  private transition(
    runId: string,
    state: ActivationState,
    extra: { lastStep?: string; lastError?: string | null; nextCheckAt?: Date | null } = {},
  ) {
    return this.prisma.emailActivationRun.update({
      where: { id: runId },
      data: {
        state,
        lastStep: extra.lastStep,
        ...(extra.lastError !== undefined ? { lastError: extra.lastError } : {}),
        ...(extra.nextCheckAt !== undefined ? { nextCheckAt: extra.nextCheckAt } : {}),
      },
    });
  }

  private async requirementsContext(
    projectId: string,
    domain: string,
  ): Promise<DnsRequirementContext> {
    void projectId;
    const dkimRecords = await this.dkimService
      .listDkimRecords(domain)
      .catch(() => [] as Array<{ name: string; value: string }>);
    return {
      domain,
      apexDomain: !domain.startsWith('www.') && domain.split('.').length === 2,
      serverIp: this.config.get<string>('SERVER_IP', ''),
      dkimRecords,
      // Centralised DMARC report mailbox (DMARC_RUA_MAILBOX), when the operator
      // set it; otherwise the domain keeps its own `dmarc@` address.
      dmarcRua: this.config.get<string>('DMARC_RUA_MAILBOX') || undefined,
    };
  }

  /**
   * Are the mail services actually reachable, distinct from "the DNS records
   * exist"? SMTP submission is the hard requirement; JMAP/webmail ride on the
   * same Stalwart and are reported, not treated as a hard gate.
   */
  private async probeMailServices(): Promise<{ smtp: boolean; jmap: boolean; webmail: boolean }> {
    const probe = await this.platformMail.check().catch(() => ({ status: 'down' as const }));
    const smtp = probe.status === 'up';
    // JMAP + webmail live on the same host; report reachability best-effort.
    let jmap = false;
    let webmail = false;
    const jmapUrl = this.config.get<string>('STALWART_JMAP_URL');
    if (jmapUrl) {
      jmap = await this.reachable(jmapUrl);
      webmail = await this.reachable(`${jmapUrl.replace(/\/jmap\/?$/, '')}/`);
    }
    return { smtp, jmap, webmail };
  }

  private async reachable(url: string): Promise<boolean> {
    try {
      const res = await fetch(url, { method: 'GET', redirect: 'follow' });
      void res;
      return true;
    } catch {
      return false;
    }
  }

  private generatePassword(): string {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
    let out = '';
    for (let i = 0; i < 20; i++) out += chars[Math.floor(Math.random() * chars.length)];
    return out;
  }

  private missingRecordMessage(checks: {
    dkim: boolean;
    spf: boolean;
    dmarc: boolean;
    mx: boolean;
    mxActualHost: string | null;
  }): string {
    const missing: string[] = [];
    if (!checks.mx) missing.push(`MX${checks.mxActualHost ? ` (currently points at ${checks.mxActualHost})` : ''}`);
    if (!checks.spf) missing.push('SPF');
    if (!checks.dkim) missing.push('DKIM');
    if (!checks.dmarc) missing.push('DMARC');
    return `Still waiting on ${missing.join(', ')}. DNS can take time to spread — if it stays this way, re-check the records or add them by hand.`;
  }

  private verificationBody(domain: string, recipient: string): string {
    return [
      'Hello,',
      '',
      `Your Fidscript email domain (${domain}) has been configured and is undergoing its final check.`,
      `This is a test message sent from your new mail infrastructure to ${recipient}.`,
      '',
      'If you did not expect this, ignore it.',
      '',
      '— Fidscript',
    ].join('\n');
  }

  private mapMessageStatus(status: string): string {
    switch (status.toUpperCase()) {
      case 'SENT':
      case 'DELIVERED':
        return 'accepted';
      case 'BOUNCED':
        return 'bounced';
      case 'SOFT_BOUNCE':
        return 'deferred';
      case 'DEAD':
        return 'bounced';
      default:
        return 'submitted';
    }
  }
}
