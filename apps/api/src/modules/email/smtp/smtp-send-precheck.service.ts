/**
 * SMTP send pre-checks — sender-identity resolution, suppression lookup,
 * and project existence check. Extracted from SmtpSendService to keep
 * that orchestration file under the 150-line ANPAS limit.
 */
import { Injectable, NotFoundException, ForbiddenException } from '@nestjs/common';
import { PrismaService } from '@/prisma/prisma.service';

/** Per-send options. Set on the caller; internal automation opt-outs live here. */
export interface SmtpSendOpts {
  /**
   * Gate the send on the domain being ACTIVE (default true). Internal flows
   * that must send *before* a domain is ACTIVE (activation verification,
   * inbound catch-all forwarding, alert notifiers, scheduled sends) pass
   * `false` — domain *ownership* is still enforced for them unconditionally.
   */
  enforceActive?: boolean;
}

@Injectable()
export class SmtpSendPrecheckService {
  constructor(private prisma: PrismaService) {}

  /** Throws if the project doesn't exist. */
  async assertProjectExists(projectId: string): Promise<void> {
    const project = await this.prisma.project.findUnique({ where: { id: projectId } });
    if (!project) throw new NotFoundException('Project not found');
  }

  /**
   * The cross-tenant boundary. Resolve the sender domain for `from` and assert
   * it belongs to the caller's project. A project may only send as addresses
   * on domains it owns. Without this, Stalwart's relaxed submission policy
   * (any local domain may be submitted by the admin account) accepts a `from`
   * on *another* project's domain and DKIM-signs it, so one project's key can
   * impersonate any registered domain.
   *
   * Returns the owned EmailDomain (id + status + the from domain) when `from`
   * is present and owned; returns null when `from` is absent (the caller falls
   * back to the platform default sender, which is not a tenant domain).
   */
  async assertSenderDomainOwnership(
    projectId: string,
    from?: string,
  ): Promise<{ domainId: string; status: string; fromDomain: string } | null> {
    if (!from) return null;
    const fromDomain = SmtpSendPrecheckService.extractDomain(from);
    const owned = await this.prisma.emailDomain.findFirst({
      where: { domain: fromDomain, projectId },
      select: { id: true, status: true },
    });
    if (!owned) {
      throw new ForbiddenException(
        `Sender domain ${fromDomain} is not owned by this project`,
      );
    }
    return { domainId: owned.id, status: owned.status, fromDomain };
  }

  /**
   * Resolve the caller-owned sender identity for `from`, for attribution only.
   * Scoped to the project so a project's messages are attributed to identities
   * on its own domains. Never gates the send — a project mailbox that isn't a
   * registered SenderIdentity still sends; it is simply attributed to the
   * domain rather than an identity. Returns null when no identity row matches.
   */
  async resolveOwnedSenderIdentity(
    projectId: string,
    from?: string,
  ): Promise<{
    senderIdentityId: string;
    senderDomainId: string;
    senderDomainStatus: string;
  } | null> {
    if (!from) return null;
    const identity = await this.prisma.senderIdentity.findFirst({
      where: { email: from, domain: { projectId } },
      include: { domain: { select: { id: true, status: true } } },
    });
    if (!identity) return null;
    return {
      senderIdentityId: identity.id,
      senderDomainId: identity.domain.id,
      senderDomainStatus: identity.domain.status,
    };
  }

  /**
   * Look up whether the recipient is suppressed for the given From domain.
   * Returns the suppression row (with reason) or null.
   */
  async findSuppressionForRecipient(fromDomain: string, recipient: string) {
    return this.prisma.emailSuppression.findFirst({
      where: { domain: { domain: fromDomain }, email: recipient.toLowerCase() },
    });
  }

  /** Helper: extract domain from a bare email address. */
  static extractDomain(from?: string): string {
    return from?.split('@')[1] ?? 'unknown';
  }
}
