import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '@/prisma/prisma.service';
import { EventService } from '@/modules/events/event.service';
import * as crypto from 'crypto';

const ORG_OWNER_PERMISSIONS = JSON.stringify(['*']);

export interface OnboardingResult {
  organizationId: string;
  /**
   * Always null since 2026-12-16: sign-up no longer creates a default
   * project. The field stays in the shape (the register response carries
   * it) so older CLI/SDK clients that read it still parse; a new account
   * simply has no projects, and the console's welcome wizard is the
   * creation journey.
   */
  projectId: null;
}

/**
 * Auto-provisions a default Organization for a newly registered user.
 *
 * Deliberately NO default project: an account opens on the console's
 * welcome wizard (the create-project journey) instead of a pre-made
 * "My First Project" — which used to force the `my-first-project`
 * slug/subdomain onto every new account and became the hostname the
 * customer's real app lived under until someone renamed it.
 *
 * Idempotent: if the user already owns an Organization, returns it
 * without re-creating. Safe to call multiple times.
 *
 * Errors are logged but never thrown — the user row has already been
 * created and we don't want to strand a registered account. A background
 * job can reconcile orphaned users later.
 */
@Injectable()
export class AuthOnboardingService {
  private readonly logger = new Logger(AuthOnboardingService.name);

  constructor(
    private prisma: PrismaService,
    private eventService: EventService,
  ) {}

  async provisionDefaults(userId: string, email: string): Promise<OnboardingResult> {
    try {
      const existingOrg = await this.prisma.organizationMember.findFirst({
        where: { userId },
        include: { organization: true },
      });

      let organizationId: string;
      if (existingOrg) {
        organizationId = existingOrg.organizationId;
      } else {
        const org = await this.createPersonalOrganization(userId, email);
        organizationId = org.id;
      }

      return { organizationId, projectId: null };
    } catch (err) {
      this.logger.error(
        `Failed to auto-provision defaults for user ${userId} (${email}): ${(err as Error).message}`,
        (err as Error).stack,
      );
      return { organizationId: '', projectId: null };
    }
  }

  private async createPersonalOrganization(userId: string, email: string) {
    const baseSlug = email.split('@')[0].toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').substring(0, 50) || 'user';
    const slug = await this.uniqueOrgSlug(baseSlug);
    const orgName = `${email.split('@')[0]}'s Organization`;

    const org = await this.prisma.organization.create({
      data: {
        name: orgName,
        slug,
        plan: 'starter',
        roles: {
          create: { name: 'OWNER', permissions: ORG_OWNER_PERMISSIONS },
        },
      },
      include: { roles: true },
    });

    const ownerRole = org.roles.find((r) => r.name === 'OWNER')!;
    await this.prisma.organizationMember.create({
      data: { organizationId: org.id, userId, roleId: ownerRole.id },
    });

    await this.eventService.emit('identity.organization.created', null, { name: org.name, slug: org.slug, source: 'signup' }, {
      actorId: userId,
      actorType: 'user',
      resourceType: 'organization',
      resourceId: org.id,
    });

    return org;
  }

  private async uniqueOrgSlug(base: string): Promise<string> {
    for (let attempt = 0; attempt < 5; attempt++) {
      const suffix = attempt === 0 ? '' : `-${crypto.randomBytes(4).toString('hex')}`;
      const candidate = `${base}${suffix}`;
      const taken = await this.prisma.organization.findUnique({ where: { slug: candidate } });
      if (!taken) return candidate;
    }
    return `${base}-${Date.now().toString(36)}`;
  }
}
