import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleInit,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { PrismaService } from '@/prisma/prisma.service';
import { EventService } from '@/modules/events/event.service';
import { RedisService } from '@/modules/redis/redis.service';
import { EmailDomainService } from './domain.service';
import { EmailActivationService } from './email-activation.service';
import { EmailApiKeyService } from './api-key.service';

const LOCK_KEY = 'email-auto-integration:lock';
const LOCK_TTL_MS = 120_000;
/**
 * The sweep cadence: DNS propagation is the only thing between "records
 * written" and "the project's codes send on its own domain", and it is not
 * something the operator should have to sit and re-verify.
 */
const SWEEP_INTERVAL_MS = 60_000;

/**
 * The email auto-integration.
 *
 * Every project gets the platform's mail system on its own domain — without a
 * human walking the Email page. The shape:
 *
 *   - a project's deployment domain reaches ACTIVE (the domains module says
 *     so with `domains.verified` / `domains.recovered` / `domains.ssl_issued`)
 *     → an email domain for that name is created (if not there), the
 *     activation flow is opened, and — only when the foreign detector sees
 *     nothing of the customer's mail standing in the way — the switch is
 *     confirmed on the platform's own account. A project-default email API
 *     key is minted so the app's transactional codes send as its own
 *     domain.
 *
 *   - while the DNS is still spreading, the activation sweeper drives the
 *     run (propagation → service health → test mailbox → verification
 *     mail), and this service's sweep settles the last gate: when the
 *     verification mail's own delivery status says it was accepted, the
 *     run is confirmed by the platform, not by a tap. Until then the
 *     project's sends fall back to the platform's company sender — the
 *     default, never a failure.
 *
 *   - the safety line: the platform never takes over mail the customer
 *     pointed elsewhere. When the foreign detector sees a third-party MX
 *     or a foreign SPF, the integration stops at the confirmation gate and
 *     the Email page asks the person for the one tap.
 *
 * Everything here is idempotent: re-running any step over a settled state
 * is a no-op, and the lock keeps a multi-replica fleet from racing the
 * same domain.
 */
@Injectable()
export class EmailAutoIntegrationService implements OnModuleInit, OnApplicationBootstrap {
  private readonly logger = new Logger(EmailAutoIntegrationService.name);

  constructor(
    private prisma: PrismaService,
    private events: EventService,
    private redis: RedisService,
    private emailDomains: EmailDomainService,
    private activation: EmailActivationService,
    private apiKeys: EmailApiKeyService,
  ) {}

  onModuleInit() {
    // The domains module's own events — both ACTIVE transitions (the health
    // checks and the reconciliation worker end in these) plus the
    // certificate-issued one, which re-settles a domain whose mail went
    // ACTIVE out from under it.
    this.events.on('domains.verified', (event) => this.onDomainActive(event));
    this.events.on('domains.recovered', (event) => this.onDomainActive(event));
    this.events.on('domains.ssl_issued', (event) => this.onDomainActive(event));
  }

  onApplicationBootstrap() {
    // The backfill: projects whose domains are already ACTIVE but whose mail
    // was never wired (created before this integration existed). Then the
    // sweep keeps the unsettled ones moving.
    setTimeout(() => {
      this.backfill().catch((err) =>
        this.logger.warn(`[email-auto-integration] backfill error: ${err instanceof Error ? err.message : err}`),
      );
      this.sweep().catch((err) =>
        this.logger.warn(`[email-auto-integration] sweep error: ${err instanceof Error ? err.message : err}`),
      );
      const timer = setInterval(() => {
        this.sweep().catch((err) =>
          this.logger.warn(`[email-auto-integration] sweep error: ${err instanceof Error ? err.message : err}`),
        );
      }, SWEEP_INTERVAL_MS);
      timer.unref?.();
      this.logger.log('EmailAutoIntegrationService initialised');
    }, 10_000);
  }

  /** The event's project + domain, best-effort — a malformed event skips. */
  private async onDomainActive(event: unknown): Promise<void> {
    const e = event as { projectId?: string; metadata?: Record<string, unknown> };
    const projectId = e?.projectId;
    const domain = String(e?.metadata?.domain ?? '');
    if (!projectId || !domain) return;
    try {
      await this.ensureForDomain(projectId, domain);
    } catch (err) {
      // A domain event must not take the rest of the event chain down.
      this.logger.warn(
        `[email-auto-integration] ${projectId}/${domain}: ${err instanceof Error ? err.message : err}`,
      );
    }
  }

  /**
   * The one entry point: make sure this project's mail rides on this domain.
   *
   * Idempotent end to end — settled projects pass through in a couple of
   * reads; unsettled ones get provisioned and are tracked by the sweep
   * until the DNS is public and the domain has settled.
   */
  async ensureForDomain(projectId: string, domain: string): Promise<void> {
    const project = await this.prisma.project.findUnique({ where: { id: projectId } });
    if (!project) return;

    // The name the mail rides on, exactly as the platform's own guard says:
    // the project's registered domain or a subdomain of it, never a name
    // the project does not own.
    await this.emailDomains.assertProjectDomainForAuto(projectId, domain);

    // 1. The email domain row, created once.
    let ed = await this.prisma.emailDomain.findFirst({ where: { projectId, domain } });
    if (!ed) {
      ed = await this.prisma.emailDomain.create({
        data: {
          projectId,
          domain,
          status: 'PENDING',
          ownershipToken: randomUUID().replace(/-/g, ''),
        },
      });
      await this.events.emit('email.domain_added' as never, projectId, {
        domainId: ed.id,
        domain,
        auto: true,
      }, {});
    }

    // 2. Already settled — just make sure the default key exists and move on.
    if (ed.status === 'ACTIVE') {
      await this.ensureDefaultKey(projectId);
      await this.emitIntegration(projectId, domain, 'active');
      return;
    }

    // 3. An activation run already in flight: respect the gate it sits on.
    const run = await this.activation.currentRun(ed.id, projectId);
    if (run && run.state === 'AWAITING_CONFIRMATION') {
      const foreign = this.foreignOf(run);
      if (foreign === null) {
        // Nothing of the customer's mail stands in the way — take the
        // switch without waiting for a human.
        await this.activation.confirm(projectId, ed.id);
        await this.emitIntegration(projectId, domain, 'progressing', { autoConfirmed: true });
      } else {
        // The customer's mail lives here. The integration stops and says
        // so plainly; the Email page carries the one-tap confirmation.
        await this.emitIntegration(projectId, domain, 'needs-confirmation', { foreign });
      }
      return;
    }
    if (run && !['FAILED', 'ACTION_REQUIRED'].includes(run.state)) {
      // An auto-progressing state — the activation sweeper drives it.
      await this.emitIntegration(projectId, domain, 'progressing', { step: run.state });
      return;
    }

    // 4. No live run (or a dead one): open the activation flow. It reads
    //    the zone, discovers what stands there, and lands at the
    //    confirmation gate with the proposal.
    const owner = await this.prisma.user.findUnique({
      where: { id: project.ownerId },
      select: { email: true },
    });
    const started = await this.activation
      .start(projectId, ed.id, owner?.email ?? '')
      .catch((err) => {
        this.logger.warn(
          `[email-auto-integration] start ${projectId}/${domain}: ${err instanceof Error ? err.message : err}`,
        );
        return null;
      });

    // 5. The key exists from the first integration, whatever the DNS says —
    //    the app can start sending the moment the domain is live.
    await this.ensureDefaultKey(projectId);

    if (started && started.state === 'AWAITING_CONFIRMATION') {
      const foreign = this.foreignOf(started);
      if (foreign === null) {
        await this.activation.confirm(projectId, ed.id);
        await this.emitIntegration(projectId, domain, 'progressing', { autoConfirmed: true });
      } else {
        await this.emitIntegration(projectId, domain, 'needs-confirmation', { foreign });
      }
    } else {
      await this.emitIntegration(projectId, domain, started?.state ?? 'progressing');
    }
  }

  /**
   * The one-tap gate, read out of a run: what foreign mail the switch would
   * replace. `null` = nothing stands in the way, the integration may
   * proceed on its own.
   */
  private foreignOf(run: unknown): string | null {
    const anyRun = (run ?? {}) as Record<string, any>;
    let res: Record<string, any> = {};
    if (anyRun.resources != null) {
      res =
        typeof anyRun.resources === 'string'
          ? JSON.parse(anyRun.resources || '{}')
          : (anyRun.resources as Record<string, any>);
    }
    const confirmations: unknown[] = Array.isArray(res.confirmations)
      ? res.confirmations
      : Array.isArray(anyRun.confirmations)
        ? (anyRun.confirmations as unknown[])
        : [];
    if (confirmations.length > 0) {
      return `Replaces ${confirmations.length} record(s) the platform does not manage`;
    }
    const detectedEmail = res.detectedEmail ?? anyRun.detectedEmail;
    if (detectedEmail) return String(detectedEmail);
    const detectedWebsite = res.detectedWebsite ?? anyRun.detectedWebsite;
    if (detectedWebsite) return String(detectedWebsite);
    return null;
  }

  /**
   * The project's default sending key: minted once, kept forever, and
   * re-readable through `EmailApiKeyService.getDefaultKey`. That
   * re-readability is the seam the install/setup system plugs into later —
   * the key a project's app uses to send its codes is something the
   * platform hands over, not something a human has to go find.
   */
  private async ensureDefaultKey(projectId: string): Promise<void> {
    await this.apiKeys
      .ensureDefaultKey(projectId)
      .catch((err) =>
        this.logger.warn(
          `[email-auto-integration] default key for ${projectId}: ${err instanceof Error ? err.message : err}`,
        ),
      );
  }

  private async emitIntegration(
    projectId: string,
    domain: string,
    status: string,
    extra: Record<string, unknown> = {},
  ): Promise<void> {
    try {
      this.events.emit('email.auto_integration' as never, projectId, { domain, status, ...extra }, {});
    } catch {
      // An integration notice must never take the domain event chain down.
    }
  }

  /**
   * The boot-time backfill: every project whose deployment domain is ACTIVE
   * gets its mail domain wired, whether or not the event that should have
   * started it was ever seen (it predates this integration, or the API was
   * down for it).
   */
  private async backfill(): Promise<void> {
    const token = randomUUID();
    const acquired = await this.redis.acquireLock(LOCK_KEY, token, LOCK_TTL_MS);
    if (!acquired) return;
    try {
      const projects = await this.prisma.project.findMany({
        where: { domains: { some: { dnsStatus: 'ACTIVE' } } },
        select: { id: true, domains: { select: { domain: true, dnsStatus: true } } },
      });
      for (const project of projects) {
        const activeDomain = project.domains
          .filter((d) => d.dnsStatus === 'ACTIVE')
          .sort((a, b) => a.domain.localeCompare(b.domain))[0];
        if (!activeDomain) continue;
        try {
          await this.ensureForDomain(project.id, activeDomain.domain);
        } catch (err) {
          this.logger.warn(
            `[email-auto-integration] backfill ${project.id}/${activeDomain.domain}: ${err instanceof Error ? err.message : err}`,
          );
        }
      }
      this.logger.log(`[email-auto-integration] backfill checked ${projects.length} project(s)`);
    } finally {
      await this.redis.releaseLock(LOCK_KEY, token).catch(() => undefined);
    }
  }

  /**
   * The propagation sweep, three jobs:
   *
   *   1. an email domain that is provisioned but not yet ACTIVE gets
   *      re-verified — the moment the records are public it settles;
   *   2. a run waiting on the user's "I got the mail" tap is settled by
   *      the platform when the mail's own delivery status says delivered
   *      (the honest truth the run already records);
   *   3. a settled domain always keeps its default key.
   */
  private async sweep(): Promise<void> {
    const token = randomUUID();
    const acquired = await this.redis.acquireLock(LOCK_KEY, token, LOCK_TTL_MS);
    if (!acquired) return; // another replica is sweeping this window
    try {
      const unsettled = await this.prisma.emailDomain.findMany({
        where: { status: { in: ['PENDING', 'VERIFIED'] } },
        select: { id: true, projectId: true, domain: true },
        take: 50,
      });
      for (const ed of unsettled) {
        // Only domains the project actually linked are swept — a project's
        // mail rides on its registered name, never on a free-typed one.
        const deploymentDomain = await this.prisma.domain.findFirst({
          where: { projectId: ed.projectId, dnsStatus: 'ACTIVE' },
          select: { domain: true },
          take: 1,
        });
        if (!deploymentDomain) continue;

        // Job 2: close the run's last gate on the delivery truth.
        const run = await this.activation.currentRun(ed.id, ed.projectId);
        if (run?.state === 'AWAITING_USER_CONFIRMATION') {
          const delivered = await this.verificationDelivered(run.id);
          if (delivered) {
            await this.activation.confirmReceived(run.id).catch((err) =>
              this.logger.warn(
                `[email-auto-integration] confirm ${ed.projectId}/${ed.domain}: ${err instanceof Error ? err.message : err}`,
              ),
            );
          }
          continue;
        }

        // Job 1: re-verify the records; settles PENDING/VERIFIED → ACTIVE
        // once they are public. A PENDING domain whose ownership record is
        // not standing is the expected "customer has not added the TXT
        // yet" state, not an error worth logging hot.
        await this.emailDomains
          .verifyDomain(ed.projectId, ed.id)
          .catch((err) =>
            this.logger.debug(
              `[email-auto-integration] ${ed.projectId}/${ed.domain} still settling: ${err instanceof Error ? err.message : err}`,
            ),
          );

        const settled = await this.prisma.emailDomain.findUnique({ where: { id: ed.id } });
        if (settled?.status === 'ACTIVE') {
          // Job 3.
          await this.ensureDefaultKey(ed.projectId);
          await this.emitIntegration(ed.projectId, ed.domain, 'active', { settledBy: 'sweep' });
        }
      }

      // Job 3 for domains that settled out of band (the activation run's
      // own confirmReceived): a settled domain never loses its key.
      const activeDomains = await this.prisma.emailDomain.findMany({
        where: { status: 'ACTIVE' },
        select: { projectId: true, domain: true },
        take: 100,
      });
      for (const row of activeDomains) {
        await this.ensureDefaultKey(row.projectId);
      }
    } finally {
      await this.redis.releaseLock(LOCK_KEY, token).catch(() => undefined);
    }
  }

  /**
   * The run's verification mail, read against the message store: delivered
   * (or accepted) is the platform's own ground truth for the "did you get
   * the mail?" gate.
   */
  private async verificationDelivered(runId: string): Promise<boolean> {
    const run = await this.prisma.emailActivationRun.findUnique({ where: { id: runId } });
    if (!run) return false;
    const raw = run.resources;
    const res =
      raw == null
        ? {}
        : typeof raw === 'string'
          ? JSON.parse(raw || '{}')
          : (raw as Record<string, unknown>);
    const messageId = res.verificationMessageId as string | undefined;
    if (!messageId) return false;
    const message = await this.prisma.emailMessage
      .findUnique({ where: { id: messageId }, select: { status: true } })
      .catch(() => null);
    if (!message) return false;
    return ['SENT', 'DELIVERED', 'ACCEPTED'].includes(message.status.toUpperCase());
  }
}
