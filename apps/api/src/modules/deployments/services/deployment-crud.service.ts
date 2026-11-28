import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '@/prisma/prisma.service';
import { EventService } from '@/modules/events/event.service';
import { DeploymentWorkerService } from '@/modules/deployments/runner/deployment-worker.service';
import { DeploymentApplyService } from '@/modules/deployments/runner/deployment-apply.service';
import {
  CreateDeploymentDto,
  UpdateBuildConfigDto,
} from '@/modules/deployments/dto/index';
import { NodeBuildpackProvider } from '@/modules/deployments/providers/node-buildpack.provider';
import { DockerBuildWorkspaceService } from '@/modules/deployments/providers/docker-build-workspace.service';
import { UserGithubService } from '@/modules/app-auth/services/user-github.service';
import { DeploymentRoutesService } from '@/modules/deployments/services/deployment-routes.service';
import { ProjectEnvVarsService } from '@/modules/deployments/services/project-env-vars.service';
import { ProjectAccessService } from '@/modules/projects/services/project-access.service';
import { DeploymentIdentityService } from './deployment-identity.service';
import { reservedHostReason } from '@/modules/domains/services/reserved-hosts';
import { join } from 'path';

@Injectable()
export class DeploymentCrudService {
  private readonly logger = new Logger(DeploymentCrudService.name);

  constructor(
    private prisma: PrismaService,
    private eventService: EventService,
    private worker: DeploymentWorkerService,
    private buildpackProvider: NodeBuildpackProvider,
    private workspace: DockerBuildWorkspaceService,
    private github: UserGithubService,
    private configService: ConfigService,
    private routes: DeploymentRoutesService,
    private envVars: ProjectEnvVarsService,
    private access: ProjectAccessService,
    private identity: DeploymentIdentityService,
    private apply: DeploymentApplyService,
  ) {}

  // ─── Framework detection (pre-deploy) ──────────────────────────────────────

  /**
   * Clone a repo shallowly, run framework detection, and return a BuildPlan
   * — without deploying. Used by the wizard's "Auto-detect" step.
   */
  async detectFramework(
    userId: string,
    projectId: string,
    dto: { gitUrl: string; branch?: string; credentials?: string },
  ) {
    projectId = await this.checkAccessOrThrow(userId, projectId);
    const ws = this.workspace.prepareWorkspace();
    try {
      // Use explicit credentials if provided, otherwise fall back to the user's
      // connected GitHub token so private repos clone without prompting (which
      // would fail in the non-TTY server environment and cause a 400 here).
      const credentials =
        dto.credentials ??
        (await this.github.getCloneCredentials(userId)) ??
        undefined;
      await this.workspace.fetchGitSource({
        url: dto.gitUrl,
        branch: dto.branch || 'main',
        credentials,
        workspace: ws,
      });
      const info = await this.buildpackProvider.detectFramework(ws);
      let plan = this.buildpackProvider.toBuildPlan(info);
      // A repository that is more than one application says so now, with the
      // list — the wizard offers them instead of the operator discovering a
      // half-deployed application later.
      const apps = plan.monorepo
        ? await this.buildpackProvider.listMonorepoApps(ws)
        : [];

      // A monorepo root is not itself an application. When the root says
      // "unknown" but applications live inside, the plan becomes the first one
      // that actually runs — a web front end before a plain service — with the
      // rest one press away on the finish screen.
      if (plan.framework === 'unknown' && apps.length > 0) {
        const preferred =
          apps.find((a) => a.framework === 'next') ??
          apps.find((a) => a.framework !== 'unknown') ??
          apps[0];
        const appInfo = await this.buildpackProvider.detectFramework(
          join(ws, preferred.path),
        );
        plan = this.buildpackProvider.toBuildPlan(appInfo);
        plan.buildTarget = preferred.path;
      }
      return { ...plan, apps };
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Framework detection failed';
      throw new BadRequestException(message);
    } finally {
      this.workspace.cleanupWorkspace(ws);
    }
  }

  // ─── Deployment CRUD ───────────────────────────────────────────────────────

  async create(userId: string, projectId: string, dto: CreateDeploymentDto) {
    // The project is resolved first: the caller may name it by its slug, and
    // the rest of this method needs its id.
    projectId = await this.checkAccessOrThrow(userId, projectId);
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
    });
    if (!project) throw new NotFoundException('Project not found');

    // The environment variables are SAVED before anything is built.
    //
    // They used to travel only inside the deployment event, which meant they
    // existed for exactly as long as the event did, and the project's own
    // variables were the only ones a later build could read. An operator who
    // typed a variable into the wizard expected it to be there for the next
    // deploy too — and a build that needs a variable should fail when it is
    // missing, not three deploys later.
    if (dto.envVars && Object.keys(dto.envVars).length > 0) {
      const saved = await this.envVars.save(projectId, dto.envVars);
      this.logger.log(
        `[deployments] Saved ${saved} environment variable(s) on project ${projectId} before building`,
      );
    }

    const version = this.generateVersion();
    // Encode the source into sourceUrl so the build runner can reconstruct it.
    //   git:     the raw URL (backward compatible)
    //   archive: "archive://<bucketId>/<objectKey>"
    // The optional dockerfilePath is appended as "?dockerfile=<path>" so it
    // reaches the build runner (it was previously dropped).
    const dockerfilePath =
      dto.source?.archive?.dockerfilePath || dto.source?.git?.dockerfilePath;
    const dockerQuery = dockerfilePath
      ? `?dockerfile=${encodeURIComponent(dockerfilePath)}`
      : '';

    let sourceUrl: string | undefined;
    if (
      dto.source?.type === 'archive' &&
      dto.source.archive?.bucketId &&
      dto.source.archive?.objectKey
    ) {
      sourceUrl = `archive://${dto.source.archive.bucketId}/${dto.source.archive.objectKey}${dockerQuery}`;
    } else {
      sourceUrl = dto.source?.git?.url
        ? `${dto.source.git.url}${dockerQuery}`
        : undefined;
    }

    // A manual deploy carries no commit — only a push does. Record the
    // branch's HEAD anyway, so the Git card's "Last commit / What is live"
    // and the push gate's lastDeployedCommit have a commit to talk about.
    // Best-effort: when it cannot be read, the release goes out commit-less
    // rather than the deploy being blocked by a GitHub hiccup.
    let commitSha = dto.commitSha || '';
    let commitMessage = dto.commitMessage || '';
    if (!commitSha && sourceUrl?.startsWith('https://github.com/')) {
      ({ commitSha, commitMessage } = await this.resolveBranchHead(project, sourceUrl, dto.branch));
    }

    const release = await this.prisma.release.create({
      data: {
        projectId,
        version,
        commitSha,
        branch: dto.branch || project.sourceBranch || 'main',
        sourceUrl,
        imageTag: `fidscript/${project.slug}:${version}`,
        commitMessage,
        createdBy: userId,
      },
    });

    const deployment = await this.prisma.deployment.create({
      data: { projectId, releaseId: release.id, status: 'PENDING' },
    });

    // The project's ONE deployment identity: this release builds under it.
    // The first call establishes it; every later call — a redeploy, a
    // push-triggered version, a rollback's new build — attaches to the
    // same one. The database allows no second, and a race between two
    // first-time calls settles on the one that committed first.
    await this.identity.establish(projectId, release.id);

    // Point the deployment at its hostname.
    //
    // The dashboard has always sent `subdomain` and `domainId` here, but the
    // DTO did not declare them and the API runs with
    // forbidNonWhitelisted — so creating a deployment with a subdomain from
    // the dashboard failed with a 400. The subdomain case also had nowhere
    // to live: the dashboard created the Domain row itself, separately, and
    // only when no domain had been picked.
    //
    // Both are handled here so every client (dashboard, SDK, CLI, MCP)
    // gets the same behaviour: the Domain row is what backs the DNS
    // section, the health checks and the operator console.
    await this.linkDeploymentDomain(
      projectId,
      deployment.id,
      project.slug,
      dto,
    );

    await this.eventService.emit(
      'deployments.deployment.created',
      projectId,
      {
        deploymentId: deployment.id,
        releaseId: release.id,
        userId,
        branch: dto.branch,
        source: dto.source,
        envVars: dto.envVars,
      },
      {
        actorId: userId,
        actorType: 'user',
        resourceType: 'deployment',
        resourceId: deployment.id,
      },
    );

    return this.formatDeployment(deployment);
  }

  /**
   * Attach a hostname to a deployment.
   *
   * `domainId` points an EXISTING Domain at the new deployment.
   * `subdomain` creates the {subdomain}.apps.{platformDomain} Domain.
   *
   * The platform already serves the wildcard *.apps.{platformDomain}
   * zone, so a subdomain needs no DNS the operator has to configure —
   * which is why it is created in `manual` mode.
   *
   * A failure here must not fail the deployment: the app is still
   * deploying, and the operator can attach the domain afterwards.
   */
  private async linkDeploymentDomain(
    projectId: string,
    deploymentId: string,
    projectSlug: string,
    dto: CreateDeploymentDto,
  ): Promise<void> {
    try {
      if (dto.domainId) {
        const existing = await this.prisma.domain.findFirst({
          where: { id: dto.domainId, projectId },
        });
        if (!existing)
          throw new NotFoundException('Domain not found in this project');
        await this.prisma.domain.update({
          where: { id: existing.id },
          data: { deploymentId },
        });
        return;
      }

      if (!dto.subdomain?.trim()) return;

      const platformDomain = this.configService.get<string>(
        'PLATFORM_DOMAIN',
        'apps.local',
      );
      const fqdn = `${dto.subdomain.trim()}.apps.${platformDomain}`;

      const already = await this.prisma.domain.findFirst({
        where: { projectId, domain: fqdn },
      });
      if (already) {
        await this.prisma.domain.update({
          where: { id: already.id },
          data: { deploymentId },
        });
        return;
      }

      await this.prisma.domain.create({
        data: {
          projectId,
          domain: fqdn,
          deploymentId,
          // It sits under the platform's own wildcard zone, so it is not a
          // custom domain and there is no DNS for the operator to set up.
          isCustom: false,
          isPrimary: true,
          apexDomain: false,
          type: ['DEPLOYMENT'],
          capabilities: {
            deployment: true,
            email: false,
            inboundEmail: false,
            tracking: false,
            api: false,
            redirect: false,
            sandbox: false,
          },
          dnsMode: 'manual',
          redirectMode: 'none',
          sslEnabled: true,
          sslStatus: 'PENDING',
          dnsStatus: 'PENDING',
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `[deployments] Could not link the deployment to its hostname: ${msg}`,
      );
    }
  }

  async list(
    userId: string,
    projectId: string,
    page = 1,
    limit = 20,
    status?: string,
  ) {
    projectId = await this.checkAccessOrThrow(userId, projectId);
    const skip = (page - 1) * limit;
    // The SDK and the MCP tool both send a `status` filter; it used to be
    // accepted and then silently ignored.
    const where: any = { projectId };
    if (status && status.toUpperCase() !== 'ALL') {
      where.status = status.toUpperCase();
    }
    const [deployments, total] = await Promise.all([
      this.prisma.deployment.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
        include: { release: true },
      }),
      this.prisma.deployment.count({ where }),
    ]);
    return {
      deployments: deployments.map((d) => this.formatDeployment(d, d.release)),
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    };
  }

  async get(userId: string, projectId: string, deploymentId: string) {
    projectId = await this.checkAccessOrThrow(userId, projectId);
    const deployment = await this.prisma.deployment.findUnique({
      where: { id: deploymentId },
      include: { release: true },
    });
    if (!deployment || deployment.projectId !== projectId)
      throw new NotFoundException('Deployment not found');
    return this.formatDeployment(deployment, deployment.release);
  }

  async getLogs(userId: string, projectId: string, deploymentId: string) {
    projectId = await this.checkAccessOrThrow(userId, projectId);
    const deployment = await this.prisma.deployment.findUnique({
      where: { id: deploymentId },
      include: { release: true },
    });
    if (!deployment || deployment.projectId !== projectId)
      throw new NotFoundException('Deployment not found');
    return { logs: deployment.release?.buildLogs || '' };
  }

  async getBuildConfig(userId: string, projectId: string) {
    projectId = await this.checkAccessOrThrow(userId, projectId);
    let config = await this.prisma.buildConfig.findUnique({
      where: { projectId },
    });
    if (!config)
      config = await this.prisma.buildConfig.create({ data: { projectId } });
    return this.formatBuildConfig(config);
  }

  async updateBuildConfig(
    userId: string,
    projectId: string,
    dto: UpdateBuildConfigDto,
  ) {
    projectId = await this.checkAccessOrThrow(userId, projectId);
    let config = await this.prisma.buildConfig.findUnique({
      where: { projectId },
    });
    if (!config)
      config = await this.prisma.buildConfig.create({ data: { projectId } });
    config = await this.prisma.buildConfig.update({
      where: { projectId },
      data: {
        ...(dto.buildTarget !== undefined && { buildTarget: dto.buildTarget }),
        ...(dto.startupTimeoutSeconds !== undefined && {
          startupTimeoutSeconds: dto.startupTimeoutSeconds,
        }),
        ...(dto.requiredEnvVars !== undefined && {
          requiredEnvVars: dto.requiredEnvVars,
        }),
        // The gate: what a missing required variable may do. 'fail' stops
        // the build naming it, 'warn' proceeds and says so, 'off' turns off
        // the auto-discovered enforcement only — the manifest still binds.
        ...(dto.envGate !== undefined && { envGate: dto.envGate }),
        // The operator's own manifest. Names and metadata only; an empty
        // array clears it, an absent field leaves it standing.
        ...(dto.envRequirements !== undefined && {
          envRequirements: dto.envRequirements.map((req) => ({
            key: req.key,
            ...(req.required !== undefined && { required: req.required }),
            ...(req.stage !== undefined && { stage: req.stage }),
            ...(req.visibility !== undefined && { visibility: req.visibility }),
            ...(req.note !== undefined && { note: req.note }),
          })),
        }),
        // The commands and the port are overrides: null means "what the
        // repository says". An empty string clears an override.
        ...(dto.installCommand !== undefined && {
          installCommand: dto.installCommand.trim() || null,
        }),
        ...(dto.buildCommand !== undefined && {
          buildCommand: dto.buildCommand.trim() || null,
        }),
        ...(dto.startCommand !== undefined && {
          startCommand: dto.startCommand.trim() || null,
        }),
        ...(dto.port !== undefined && { port: dto.port || null }),
        // The ceilings: once set they bind every future container for the
        // project. There is no "back to default" — the default is the floor
        // of safety, and a person who raised it does not quietly lower it.
        ...(dto.memoryLimitMb !== undefined && {
          memoryLimitMb: dto.memoryLimitMb,
        }),
        ...(dto.cpuLimitMillicpu !== undefined && {
          cpuLimitMillicpu: dto.cpuLimitMillicpu,
        }),
      },
    });
    return this.formatBuildConfig(config);
  }

  /**
   * Whether a subdomain of the platform's own application zone is free.
   *
   * The name has to read as a hostname label, it cannot be one of the
   * names the platform answers on itself, and no other project's domain
   * row may already hold it. The answer says which of the three it is, so
   * the wizard can say "taken" instead of failing at deploy time.
   */
  async checkSubdomain(
    userId: string,
    projectId: string,
    subdomain: string,
  ): Promise<{ available: boolean; reason?: string }> {
    await this.checkAccessOrThrow(userId, projectId);
    const sub = subdomain.trim().toLowerCase();
    if (!/^[a-z0-9]([a-z0-9-]{0,30}[a-z0-9])?$/.test(sub)) {
      return {
        available: false,
        reason: 'Use lowercase letters, numbers and hyphens (max 32).',
      };
    }
    const platformDomain = this.configService.get<string>(
      'PLATFORM_DOMAIN',
      'apps.local',
    );
    const reserved = reservedHostReason(`${sub}.${platformDomain}`, platformDomain);
    if (reserved) {
      return { available: false, reason: 'That name is reserved.' };
    }
    const fqdn = `${sub}.apps.${platformDomain}`;
    const taken = await this.prisma.domain.findFirst({
      where: { domain: fqdn, projectId: { not: projectId } },
      select: { id: true },
    });
    if (taken) {
      return { available: false, reason: 'That name is already in use.' };
    }
    return { available: true };
  }

  async stop(userId: string, projectId: string, deploymentId: string) {
    projectId = await this.checkAccessOrThrow(userId, projectId, [
      'developer',
      'admin',
      'owner',
    ]);
    await this.worker.stopDeployment(deploymentId, userId);
    return this.get(userId, projectId, deploymentId);
  }

  async restart(userId: string, projectId: string, deploymentId: string) {
    projectId = await this.checkAccessOrThrow(userId, projectId, [
      'developer',
      'admin',
      'owner',
    ]);
    await this.worker.restartDeployment(deploymentId, userId);
    return this.get(userId, projectId, deploymentId);
  }

  async destroy(userId: string, projectId: string, deploymentId: string) {
    projectId = await this.checkAccessOrThrow(userId, projectId, [
      'admin',
      'owner',
    ]);
    await this.worker.destroyDeployment(deploymentId, userId);
    // Its custom-domain routes have to go with it, or Traefik keeps
    // routing the hostname to a container that no longer exists.
    await this.routes.sync();
    return { success: true };
  }

  async rollback(
    userId: string,
    projectId: string,
    deploymentId: string,
    targetDeploymentId?: string,
  ) {
    projectId = await this.checkAccessOrThrow(userId, projectId, [
      'admin',
      'owner',
    ]);
    const deployment = await this.prisma.deployment.findUnique({
      where: { id: deploymentId },
    });
    if (!deployment || deployment.projectId !== projectId)
      throw new NotFoundException('Deployment not found');
    if (deployment.status !== 'SUCCESS')
      throw new BadRequestException('Can only rollback successful deployments');
    if (targetDeploymentId) {
      const target = await this.prisma.deployment.findUnique({
        where: { id: targetDeploymentId },
      });
      if (!target || target.projectId !== projectId)
        throw new NotFoundException('Rollback target deployment not found');
      if (target.status !== 'SUCCESS')
        throw new BadRequestException(
          'Can only roll back to a successful deployment',
        );
      if (target.id === deploymentId)
        throw new BadRequestException(
          'A deployment cannot be rolled back to itself',
        );
    }
    await this.worker.rollbackToPreviousImage(
      deploymentId,
      userId,
      targetDeploymentId,
    );
    return this.get(userId, projectId, deploymentId);
  }

  /**
   * Re-run the live container under the project's current build settings.
   *
   * Ceilings are fixed when a container is created, so a limit that changed
   * sits in the build config until the next deploy. This applies it now: the
   * same image, same release, a new envelope. The access rule matches
   * rollback — the person must be able to manage the project's deployments.
   */
  async applyBuildConfig(userId: string, projectId: string) {
    projectId = await this.checkAccessOrThrow(userId, projectId, [
      'admin',
      'owner',
    ]);
    return this.apply.applyBuildConfig(projectId);
  }

  /**
   * Check that the caller may act on the project, and answer with the
   * project's **id**.
   *
   * A project can be named by its slug or by its id — the dashboard's
   * project console uses the slug, because that is what the address carries.
   * The queries below need the id, so the slug is resolved here, once, and
   * every one of them uses the answer.
   *
   * The check itself is the platform's shared one (`ProjectAccessService`),
   * which knows about the workspaces as well as the memberships — this file
   * used to carry its own copy, and it knew only the id.
   */
  private async checkAccessOrThrow(
    userId: string,
    projectId: string,
    minRoles?: string[],
  ): Promise<string> {
    // API-key callers already passed ProjectMemberGuard — allow through.
    if (userId === 'api-key') {
      const project = await this.prisma.project.findFirst({
        where: { OR: [{ id: projectId }, { slug: projectId }] },
        select: { id: true },
      });
      return project?.id ?? projectId;
    }
    const project = await this.access.findProjectWithAccess(userId, projectId);
    if (minRoles && minRoles.length > 0) {
      await this.access.checkPermission(userId, projectId, minRoles);
    }
    return project.id;
  }

  private generateVersion() {
    return `${Date.now().toString(36)}-${Math.random().toString(36).substring(2, 6)}`;
  }

  private formatDeployment(d: any, release?: any) {
    return {
      id: d.id,
      projectId: d.projectId,
      releaseId: d.releaseId || null,
      status: d.status?.toLowerCase(),
      deploymentUrl: d.deploymentUrl || null,
      rolledBackToId: d.rolledBackToId || null,
      createdAt: d.createdAt,
      completedAt: d.completedAt || null,
      branch: release?.branch || null,
      commitSha: release?.commitSha || null,
      commitMessage: release?.commitMessage || null,
      imageTag: release?.imageTag || null,
      // Strip the internal "?dockerfile=..." query and archive:// scheme from
      // the value exposed to the frontend — callers see a clean git URL or
      // the raw object key for archive sources.
      sourceUrl: this.cleanSourceUrlForApi(release?.sourceUrl),
      sourceType: release?.sourceUrl?.startsWith('archive://')
        ? 'archive'
        : release?.sourceUrl
          ? 'git'
          : null,
      version: release?.version || null,
      // The environment gate's report, when the gate ran: the requirements,
      // the misses, and the commit + config it checked — already redacted,
      // so a panel built on it can never show a value it was not meant to.
      // Null on deployments from before the gate existed.
      envValidation: release?.envValidation ?? null,
    };
  }

  /**
   * The branch's HEAD commit, as the owner's GitHub connection reads it —
   * for a manual deploy, which otherwise carries no commit. Best-effort:
   * any failure (no connection, expired token, network) yields an empty
   * commit rather than blocking the deploy.
   */
  private async resolveBranchHead(
    project: { ownerId: string; sourceBranch: string | null },
    sourceUrl: string,
    branch: string | undefined,
  ): Promise<{ commitSha: string; commitMessage: string }> {
    try {
      const repo = sourceUrl
        .replace(/^https:\/\/github\.com\//, '')
        .replace(/^git@github\.com:/, '')
        .replace(/\.git$/, '')
        .split('?')[0];
      const name = branch || project.sourceBranch || 'main';
      const branches = await this.github.listBranches(project.ownerId, repo);
      const head = branches.find((b) => b.name === name)?.commit?.sha ?? '';
      return { commitSha: head, commitMessage: '' };
    } catch (err) {
      this.logger.warn(
        `[deployments] Could not record the branch HEAD commit: ${err instanceof Error ? err.message : String(err)}`,
      );
      return { commitSha: '', commitMessage: '' };
    }
  }

  /**
   * Remove the internal encoding from a stored sourceUrl before returning it
   * via the API. Git URLs keep their scheme/host but lose the dockerfile query;
   * archive sources return their object key only.
   */
  private cleanSourceUrlForApi(raw?: string): string | null {
    if (!raw) return null;
    const noQuery = raw.split('?')[0];
    const archiveMatch = noQuery.match(/^archive:\/\/[^/]+\/(.+)$/);
    if (archiveMatch) return archiveMatch[1];
    return noQuery;
  }

  private formatBuildConfig(c: any) {
    return {
      id: c.id,
      projectId: c.projectId,
      buildTarget: c.buildTarget || null,
      startupTimeoutSeconds: c.startupTimeoutSeconds ?? 120,
      requiredEnvVars: c.requiredEnvVars ?? [],
      // The gate and the operator's own manifest, as they stand: a null
      // gate is the runner's 'fail' default; a null manifest means the
      // repository's own declarations stand on their own.
      envGate: c.envGate ?? null,
      envRequirements: c.envRequirements ?? [],
      // The overrides, as they stand: null means "what the repository says".
      installCommand: c.installCommand || null,
      buildCommand: c.buildCommand || null,
      startCommand: c.startCommand || null,
      port: c.port ?? null,
      // The ceilings, as they stand: null means the platform default.
      memoryLimitMb: c.memoryLimitMb ?? null,
      cpuLimitMillicpu: c.cpuLimitMillicpu ?? null,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
    };
  }
}
