import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { PATH_METADATA } from '@nestjs/common/constants';
import { PrismaService } from '@/prisma/prisma.service';
import { resolveProjectAddress } from '@/common/project-address';

/**
 * Guard that verifies the calling identity may act on the project identified
 * by the `:projectId` route parameter.
 *
 * Must run AFTER `JwtAuthGuard` (or `ApiKeyOrJwtGuard`). On the JWT path it
 * reads `request.user.userId`; on the API-key path it enforces the key's own
 * scope.
 *
 * Accepts both UUID (e.g. 9b3a1c2e-...) and slug (e.g. kennedy-test)
 * for backwards-compat with existing routes — mirrors `ProjectAccessService`.
 *
 * Apply as the second guard in the chain:
 *   `@UseGuards(JwtAuthGuard, ProjectMemberGuard)`
 *   `@UseGuards(ApiKeyOrJwtGuard, ProjectMemberGuard)`
 */
@Injectable()
export class ProjectMemberGuard implements CanActivate {
  constructor(private prisma: PrismaService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const user = request.user as
      | { userId?: string; isApiKey?: boolean; keyType?: string; projectId?: string }
      | undefined;
    const caller = user;
    let userId = caller?.userId;

    if (!userId || !caller) {
      throw new ForbiddenException('Authentication required');
    }

    // Support both :projectId and :id route parameter names — ProjectsMembersController
    // uses :id while other controllers use :projectId.
    const rawId = request.params?.projectId ?? request.params?.id;
    if (!rawId) {
      throw new ForbiddenException('Missing projectId in route');
    }

    // A PROJECT key (fpk_) belongs to exactly one project, and may only ever
    // reach that project.
    //
    // It used to pass through unconditionally, on the strength of a comment
    // claiming the upstream guard had already compared the key's project with
    // the URL's. It had not: the guard ATTACHED the key's project and never
    // compared it. A key minted for one project could therefore read, rename
    // and delete another project's resources — including its database
    // connection string, with the password in it.
    if (caller.isApiKey) {
      if (caller.keyType === 'account') {
        // An ACCOUNT key (fsk_) belongs to a person and acts with that
        // person's rights, so the membership check below runs for it as it
        // does for a session. Its user id is already the person's.
        userId = caller.userId as string;
      } else if (caller.keyType === 'project' || caller.keyType === 'email') {
        // An EMAIL key (ek_) is project-owned like a project key: it was
        // minted on one project's console and may only ever reach that
        // project's mail.
        const keyProjectId = await this.resolveProjectId(caller.projectId);
        const routeProjectId = await this.resolveProjectId(rawId);
        if (!keyProjectId || keyProjectId !== routeProjectId) {
          throw new ForbiddenException('This API key is not valid for this project');
        }
        return true;
      } else {
        // A credential whose kind is unknown is not trusted.
        throw new ForbiddenException('Unsupported credential');
      }
    }

    // One resolver answers all three addresses: the full UUID, the slug
    // (the console's address), and a UUID fragment — the CLI prints ids
    // truncated, and a copied-back fragment must not 404 the whole
    // project-scoped surface.
    const resolved = await resolveProjectAddress(
      this.prisma,
      rawId,
      { id: true, ownerId: true, organizationId: true },
    );
    const project = resolved as unknown as {
      id: string;
      ownerId: string;
      organizationId?: string;
    } | null;
    if (!project) {
      // A fragment that names several projects is refused rather than
      // guessed; the message says which address was tried.
      const hint =
        /^[0-9a-f-]+$/i.test(rawId) && rawId.length < 36
          ? ' — that id is a fragment; use the full UUID or the slug'
          : '';
      throw new NotFoundException(`Project not found${hint}`);
    }

    // The route may carry the project's **slug** — the dashboard's project
    // console addresses a project by its slug — and the services behind this
    // guard work with its **id**. The id is put back into the request here,
    // once, so every one of them receives the same thing whatever the
    // address said.
    //
    // The parameter that names the project is the one the **route** uses for
    // it: `:projectId` in most modules, `:id` in the projects module itself.
    // It is read from the route's own metadata rather than guessed, because
    // `:id` also names a domain, a mailbox and a rule.
    if (project.id !== rawId) {
      const projectParam = this.projectParamName(context);
      const params = request.params as Record<string, string>;
      if (params[projectParam]) params[projectParam] = project.id;
    }

    if (project.ownerId === userId) {
      return true;
    }

    const membership = await this.prisma.projectMember.findUnique({
      where: { projectId_userId: { projectId: project.id, userId } },
      select: { id: true },
    });

    if (!membership) {
      // A bare "not a project member" forces the operator to guess who to
      // ask. Name the owner and the workspace — the C3 ask: the error is
      // the ticket to fix the gap. (String message, not a payload object:
      // every consumer — the CLI, the SDK, the dashboard — prints `message`
      // verbatim, so the guidance has to live in the text.)
      const owner = await this.prisma.user.findUnique({
        where: { id: project.ownerId },
        select: { email: true, name: true },
      });
      const organization = 'organizationId' in project && project.organizationId
        ? await this.prisma.organization.findUnique({
            where: { id: project.organizationId },
            select: { name: true },
          })
        : null;
      const ownerClause = `owned by ${owner?.email ?? 'the project owner'}${owner?.name ? ` (${owner.name})` : ''}`;
      const where = organization ? `in workspace ${organization.name}, ${ownerClause}` : ownerClause;
      throw new ForbiddenException(
        `Access denied: not a project member — this project is ${where}. ` +
          `Add the current account as a member (dashboard: project → Members, or ` +
          `'fidscript members add <email> -p <project>') or sign in with the owning account.`,
      );
    }

    return true;
  }

  /**
   * The name of the parameter that carries the project in this route.
   *
   * `projects/:projectId/deployments` names it `projectId`; `projects/:id` names
   * it `id`; `projects/:projectId/domains/:id` names the project `projectId`
   * and the domain `id`.
   */
  private projectParamName(context: ExecutionContext): string {
    const controllerPath =
      Reflect.getMetadata(PATH_METADATA, context.getClass()) ?? '';
    const methodPath = Reflect.getMetadata(PATH_METADATA, context.getHandler()) ?? '';
    const segments = `${controllerPath}/${methodPath}`.split('/').filter(Boolean);
    const afterProjects = segments.indexOf('projects') + 1;
    const candidate = segments[afterProjects];
    return candidate?.startsWith(':') ? candidate.slice(1) : 'projectId';
  }

  /**
   * The project's id, from a UUID, a slug or a UUID fragment.
   *
   * A key's project is stored as a UUID and the route may carry a slug or a
   * fragment, so both sides of the comparison have to be resolved before
   * they can be compared.
   */
  private async resolveProjectId(raw: string | undefined): Promise<string | null> {
    if (!raw) return null;
    const resolved = await resolveProjectAddress(this.prisma, raw, { id: true });
    return resolved ? (resolved.id as string) : null;
  }
}
