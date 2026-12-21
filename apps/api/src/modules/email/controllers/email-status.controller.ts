import { Controller, Get, Post, Body, Param, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiKeyOrJwtGuard } from '@/modules/auth/guards/api-key-or-jwt.guard';
import { ProjectMemberGuard } from '@/modules/auth/guards/project-member.guard';
import { InfrastructureService } from '@/modules/infrastructure/infrastructure.service';
import { MailDnsService } from '@/modules/email/dns/mail-dns.service';
import { EmailDomainService } from '@/modules/email/services/domain.service';

/**
 * EmailStatusController — the single source of truth for the
 * dashboard's Email tab.
 *
 * `GET /api/v1/projects/:projectId/email/status` returns everything
 * the F06 dashboard needs to render the "✓ Configured / ✓ Verified"
 * tiles. Sourced entirely from the Infrastructure layer + the
 * email services — no direct Prisma calls.
 *
 * Auth: ApiKeyOrJwtGuard (JWT or fpk_ key) + ProjectMemberGuard.
 */
@Controller('projects/:projectId/email')
@UseGuards(ApiKeyOrJwtGuard, ProjectMemberGuard)
export class EmailStatusController {
  constructor(
    private infra: InfrastructureService,
    private mailDns: MailDnsService,
    private emailDomain: EmailDomainService,
    private config: ConfigService,
  ) {}

  /**
   * The company sender the platform falls back to — the From every project
   * mail rides on until its own domain is live (or as the standing default
   * for a project that has none). Read from the environment, so the screen
   * says who the mail is actually from, not what the code would guess.
   */
  private infraPlatformSender(): string {
    return this.config.get<string>('SMTP_FROM', 'noreply@fidscript.com');
  }

  @Get('status')
  async status(@Param('projectId') projectId: string) {
    const infra = await this.infra.getProjectInfrastructure(projectId);
    // The mail follows the project's own name: the infrastructure record, or
    // the email domain the project registered (what one-click "Set up" made).
    const infraEmail = infra.email;
    const registered = infraEmail ? null : await this.emailDomain.firstEmailDomain(projectId);
    const email:
      | { domain: string; status: string | null; dkimSelector?: string | null; dkimPublicKey?: string | null }
      | null =
      infraEmail ??
      (registered
        ? {
            domain: registered.domain,
            status: registered.status,
            dkimSelector: registered.dkimSelector,
            dkimPublicKey: registered.dkimPublicKey,
          }
        : null);

    const liveChecks = email
      ? await this.mailDns.verifyEmailDns(projectId, email.domain)
      : {
          dkim: false,
          spf: false,
          dmarc: false,
          mx: false,
          bimi: false,
          mxActualHost: null,
          dkimNames: [] as string[],
          unverifiable: true,
        };

    // The domain's brand settings — the policy the zone carries and the
    // logo it points at. These live on the email domain row, which is what
    // the brand card edits, whether or not the infrastructure record also
    // names an email host.
    const brandDomain = await this.emailDomain.firstEmailDomain(projectId);

    return {
      projectId,
      domain: email?.domain ?? null,
      dkim: {
        selector: email?.dkimSelector ?? null,
        publicKey: email?.dkimPublicKey ?? null,
        // The live Stalwart record names this domain should carry — the UI
        // can say which key is expected, not just that DKIM failed.
        selectors: liveChecks.dkimNames ?? [],
        verified: liveChecks.dkim,
      },
      spf: { verified: liveChecks.spf },
      dmarc: {
        verified: liveChecks.dmarc,
        // The enforcement level the domain publishes (the default stands
        // until it is set: quarantine).
        policy: brandDomain?.dmarcPolicy ?? 'quarantine',
      },
      bimi: {
        configured: (brandDomain?.bimiLogoUrl ?? null) !== null,
        logoUrl: brandDomain?.bimiLogoUrl ?? null,
        inZone: liveChecks.bimi,
      },
      mx: {
        verified: liveChecks.mx,
        host: email ? `mail.${email.domain}` : null,
        // The apex MX target that is actually in the zone — a third-party
        // host here is the "pending but wrong" state the screen must show.
        actualHost: liveChecks.mxActualHost ?? null,
      },
      // True when a check could not be performed (no zone / Stalwart down)
      // rather than when a record was actually found wrong.
      checksUnverifiable: liveChecks.unverifiable ?? false,
      cloudflare: {
        connected: infra.cloudflare.connected,
        zoneId: infra.cloudflare.zoneId,
      },
      // The auto-integration, as the screen shows it: what the project's
      // codes are riding on right now. An ACTIVE mail domain means they
      // send from the project's own name; anything less means the platform
      // company sender is the fallback in force — the honest state, not a
      // silent default.
      // Based on the registered EmailDomain row (the one the auto-integration
      // drives, always fetched independent of the infra record): its status
      // string is authoritative. `brandDomain` is null when the project has
      // linked no mail domain at all — then the company sender is the whole
      // story.
      autoIntegration: {
        domain: brandDomain?.domain ?? null,
        domainStatus: brandDomain?.status ?? 'NOT_CONFIGURED',
        fallbackInEffect: brandDomain?.status !== 'ACTIVE',
        fallbackSender: this.infraPlatformSender(),
      },
      status: email?.status ?? 'NOT_CONFIGURED',
      smtpHost: (email as { smtpHost?: string } | null)?.smtpHost ?? null,
      imapHost: (email as { imapHost?: string } | null)?.imapHost ?? null,
      jmapUrl: (email as { jmapUrl?: string } | null)?.jmapUrl ?? null,
    };
  }

  /**
   * One click: write the project's mail records (MX/SPF/DKIM/DMARC) for the
   * name the project already registered, and report which are confirmed.
   * The optional body's `domain` overrides the registered name.
   */
  @Post('setup')
  async setup(
    @Param('projectId') projectId: string,
    @Body() body: { domain?: string } | undefined,
  ) {
    return this.emailDomain.setup(projectId, body?.domain);
  }
}
