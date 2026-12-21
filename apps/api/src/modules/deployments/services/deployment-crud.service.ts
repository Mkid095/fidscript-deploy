import { Injectable } from '@nestjs/common';
import {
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
import { DeploymentStateService } from '@/modules/deployments/runner/deployment-state.service';
import { DockerCommandService } from '@/modules/deployments/runner/docker-command.service';
import { DockerLifecycleService } from '@/modules/deployments/runner/docker-lifecycle.service';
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
import { PlatformHostnamesService } from '@/modules/domains/services/platform-hostnames.service';
import { getProfile } from '@/modules/deployments/types/deployment-profile';
import { deploymentContainerName } from '@/modules/deployments/runner/container-name';
import { resolveDeploymentAddress } from '@/common/deployment-address';
import { join } from 'path';
import type { Prisma } from '@prisma/client';

/**
 * How many times the platform gives the SAME commit another try on the
 * SAME row before it stops and a person looks. One attempt is the original
 * run; the rest are retries. The cap lives on the row (`attempt`), not in
 * a separate table: the history is the row's own timeline.
 */
const MAX_DEPLOYMENT_ATTEMPTS = 5;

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
    private hostnames: PlatformHostnamesService,
    private state: DeploymentStateService,
    private dockerCommand: DockerCommandService,
    private dockerLifecycle: DockerLifecycleService,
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
    // A named commit (CI's "build this exact SHA") travels on the same
    // query as the dockerfile path, so the runner can check it out.
    const gitSha = dto.source?.git?.sha;
    const gitQueryParts: string[] = [];
    if (dockerfilePath) gitQueryParts.push(`dockerfile=${encodeURIComponent(dockerfilePath)}`);
    if (gitSha) gitQueryParts.push(`sha=${encodeURIComponent(gitSha)}`);
    const dockerQuery =
      gitQueryParts.length > 0 ? `?${gitQueryParts.join('&')}` : '';

    let sourceUrl: string | undefined;
    if (
      dto.source?.type === 'archive' &&
      dto.source.archive?.bucketId &&
      dto.source.archive?.objectKey
    ) {
      sourceUrl = `archive://${dto.source.archive.bucketId}/${dto.source.archive.objectKey}${dockerQuery}`;
    } else {
      // A git deploy names its repository two ways: the explicit URL, or
      // the project's own source (the fallback the runner uses). Either way
      // the optional query (dockerfile path, the exact commit to build) has
      // to travel with it — a sha that never reaches sourceUrl never reaches
      // the runner.
      const gitUrl = dto.source?.git?.url || project.sourceRepo;
      sourceUrl = gitUrl ? `${gitUrl}${dockerQuery}` : undefined;
    }

    // A manual deploy names its commit two ways: the top-level `commitSha`
    // (a push), or a `sha` on the git source (CI rebuilding a known commit).
    // Either is recorded as the release's commit. When neither is set, record
    // the branch's HEAD so the Git card's "what is live" and the push gate's
    // lastDeployedCommit have a commit to talk about. Best-effort: when it
    // cannot be read, the release goes out commit-less rather than the deploy
    // being blocked by a GitHub hiccup.
    let commitSha = dto.commitSha || gitSha || '';
    let commitMessage = dto.commitMessage || '';
    if (!commitSha && sourceUrl?.split('?')[0].startsWith('https://github.com/')) {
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
      data: {
        projectId,
        releaseId: release.id,
        status: 'PENDING',
        // Where this deployment came from — a push, a person, a retry.
        // The queue and the diagnostics read it back, so a row always says
        // who made it move.
        triggerSource: dto.triggerSource ?? 'manual',
        // A retry is a new build of a deployment that failed: the row says
        // which one it is the second attempt of. Only ever written at
        // creation — SUPERSEDED, by contrast, is written only by the queue.
        ...(dto.retriedFrom ? { retriedFromId: dto.retriedFrom } : {}),
      },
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

    return this.formatDeployment(deployment, release);
  }

  /**
   * Attach a hostname to a deployment.
   *
   * `domainId` points an EXISTING Domain at the new deployment.
   * `subdomain` creates the {subdomain}.{platformDomain} Domain.
   *
   * The platform already serves the wildcard *.{platformDomain}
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

      const fqdn = this.hostnames.defaultHost(dto.subdomain.trim());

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
      deployments: await Promise.all(
        deployments.map((d) =>
          this.formatDeployment(d, (d as any).release),
        ),
      ),
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
    };
  }

  async get(userId: string, projectId: string, deploymentId: string) {
    projectId = await this.checkAccessOrThrow(userId, projectId);
    const deployment = await this.resolveInProject(projectId, deploymentId);
    if (!deployment) throw new NotFoundException('Deployment not found');
    return this.formatDeployment(deployment, (deployment as any).release);
  }

  async getLogs(userId: string, projectId: string, deploymentId: string) {
    projectId = await this.checkAccessOrThrow(userId, projectId);
    const deployment = await this.resolveInProject(projectId, deploymentId);
    if (!deployment) throw new NotFoundException('Deployment not found');
    return { logs: (deployment.release as any)?.buildLogs || '' };
  }

  /**
   * A deployment is addressed by its full id or a truncated one: the CLI
   * prints ids short, and a fragment typed back must find its row. The
   * fragment is scoped to the caller's project, so it cannot read another
   * project's deployments by prefix-guessing.
   */
  private async resolveInProject(
    projectId: string,
    rawDeploymentId: string,
  ) {
    const address = await resolveDeploymentAddress(
      this.prisma,
      projectId,
      rawDeploymentId,
    );
    if (!address) return null;
    return this.prisma.deployment.findUnique({
      where: { id: address.id },
      include: { release: true },
    });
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
        // The replacement doctrine and its gates. Read at deployment time,
        // so a switch lands on the NEXT deployment — the one in flight
        // finishes under the doctrine it started under.
        ...(dto.strategy !== undefined && { strategy: dto.strategy }),
        ...(dto.migrateCommand !== undefined && {
          migrateCommand: dto.migrateCommand.trim() || null,
        }),
        ...(dto.verifyCommand !== undefined && {
          verifyCommand: dto.verifyCommand.trim() || null,
        }),
        ...(dto.autoPromote !== undefined && { autoPromote: dto.autoPromote }),
        ...(dto.drainSeconds !== undefined && { drainSeconds: dto.drainSeconds }),
        ...(dto.rollbackWindowMinutes !== undefined && {
          rollbackWindowMinutes: dto.rollbackWindowMinutes,
        }),
        ...(dto.autoRollback !== undefined && {
          autoRollback: dto.autoRollback,
        }),
        ...(dto.verificationWindowSeconds !== undefined && {
          verificationWindowSeconds: dto.verificationWindowSeconds,
        }),
        ...(dto.verificationErrorRatePct !== undefined && {
          verificationErrorRatePct: dto.verificationErrorRatePct,
        }),
        ...(dto.verificationMinSamples !== undefined && {
          verificationMinSamples: dto.verificationMinSamples,
        }),
        ...(dto.resourceGuard !== undefined && { resourceGuard: dto.resourceGuard }),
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
    const platformDomain = this.hostnames.platformDomain;
    const reserved = reservedHostReason(this.hostnames.defaultHost(sub), platformDomain);
    if (reserved) {
      return { available: false, reason: 'That name is reserved.' };
    }
    const fqdn = this.hostnames.defaultHost(sub);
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
    const id = await this.resolveId(projectId, deploymentId);
    await this.worker.stopDeployment(id, userId);
    return this.get(userId, projectId, id);
  }

  async restart(userId: string, projectId: string, deploymentId: string) {
    projectId = await this.checkAccessOrThrow(userId, projectId, [
      'developer',
      'admin',
      'owner',
    ]);
    const id = await this.resolveId(projectId, deploymentId);
    await this.worker.restartDeployment(id, userId);
    return this.get(userId, projectId, id);
  }

  async destroy(userId: string, projectId: string, deploymentId: string) {
    projectId = await this.checkAccessOrThrow(userId, projectId, [
      'admin',
      'owner',
    ]);
    const id = await this.resolveId(projectId, deploymentId);
    await this.worker.destroyDeployment(id, userId);
    // Its custom-domain routes have to go with it, or Traefik keeps
    // routing the hostname to a container that no longer exists.
    await this.routes.sync();
    return { success: true };
  }

  /** Resolve the address to a full id, throwing the one 404 for either
   * "no such deployment" and "it belongs to another project". */
  private async resolveId(
    projectId: string,
    rawDeploymentId: string,
  ): Promise<string> {
    const address = await resolveDeploymentAddress(
      this.prisma,
      projectId,
      rawDeploymentId,
    );
    if (!address) throw new NotFoundException('Deployment not found');
    return address.id;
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
    deploymentId = await this.resolveId(projectId, deploymentId);
    if (targetDeploymentId) {
      targetDeploymentId = await this.resolveId(projectId, targetDeploymentId);
    }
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
   * Cancel a deployment that has not reached production.
   *
   *  - **QUEUED / PENDING** — the row has not built. It becomes CANCELLED,
   *    says why, and the lane behind it wakes: the queue's newest commit
   *    moves forward on the same event a finished build would send.
   *
   *  - **DEPLOYING (stuck cutover)** — the build finished and the new
   *    container is up; only the flip is missing. The container is probed:
   *    healthy, it is what production is going to be anyway, so the cancel
   *    FINISHES the cutover (the only way out that leaves the platform in a
   *    working state — the new container already answers the health path
   *    that a person would keep waiting for). Unhealthy, it is torn down
   *    and the row is CANCELLED with the reason; the previous version
   *    keeps serving, and the queue wakes.
   *
   *  - Anything terminal says what it is: the row cannot be cancelled,
   *    because there is nothing left to stop.
   */
  async cancel(
    userId: string,
    projectId: string,
    deploymentId: string,
  ) {
    projectId = await this.checkAccessOrThrow(userId, projectId, [
      'developer',
      'admin',
      'owner',
    ]);
    const id = await this.resolveId(projectId, deploymentId);
    const deployment = await this.prisma.deployment.findUnique({
      where: { id },
    });
    if (!deployment) throw new NotFoundException('Deployment not found');

    if (['QUEUED', 'PENDING'].includes(deployment.status)) {
      await this.cancelWaiting(id, projectId, 'Cancelled by the operator');
      return this.get(userId, projectId, id);
    }

    if (deployment.status === 'BUILDING') {
      // The build is mid-pipeline: tearing it down in place would stop it
      // between its stages, and a half build is the mess a boundary exists
      // to avoid. The request is recorded on the row, and the pipeline
      // itself stops at the next stage boundary it meets — after the fetch,
      // or after the image export — where no container has started and
      // production is exactly what it was. A cancel that lands here is a
      // promise with a known arrival point, and the row says it.
      const now = new Date();
      await this.prisma.deployment.update({
        where: { id },
        data: { cancelRequestedAt: now },
      });
      await this.eventService.emit(
        'deployments.deployment.cancel-requested',
        projectId,
        { deploymentId: id },
        {
          actorId: userId,
          actorType: 'user',
          resourceType: 'deployment',
          resourceId: id,
        },
      );
      return {
        id,
        status: 'building',
        cancelRequested: true,
        cancelRequestedAt: now,
        message:
          'Cancellation requested — it takes effect at the build\'s next stage boundary, and production is untouched until then.',
      };
    }

    if (deployment.status === 'DEPLOYING') {
      const probe = await this.state.probeCutover(id, projectId);
      if (deployment.stage === 'awaiting-promotion') {
        // A held candidate is one its owner CHOSE not to promote. Cancelling
        // it must not finish the cutover the owner was deferring — it tears
        // the candidate down (unrouted: nothing in production changes) and
        // wakes the queue behind the lane.
        await this.cancelDeploying(
          id,
          projectId,
          probe?.containerName,
          userId,
          'Candidate discarded by the operator — production was never touched',
        );
        return this.get(userId, projectId, id);
      }
      if (probe?.healthy) {
        // The new container is up and answering: finishing is the only
        // cancel that leaves the platform working — a person who cancels a
        // stuck cutover wants the mess gone, and the flip is the mess.
        await this.finalize(id, projectId, userId);
        return this.get(userId, projectId, id);
      }
      await this.cancelDeploying(id, projectId, probe?.containerName, userId);
      return this.get(userId, projectId, id);
    }

    throw new BadRequestException(
      `This deployment is ${deployment.status.toLowerCase()} and cannot be cancelled — ` +
        `it is not waiting, and its cutover is not in flight.`,
    );
  }

  /**
   * Retry — the same row, capped.
   *
   * A retry is the platform giving the SAME commit another try on the SAME
   * row: the attempt counter moves, the timeline gains a `retry` entry, and
   * the row re-enters the queue as QUEUED. The build runs from scratch
   * (the failed attempt's workspace and candidate are already gone), and
   * the coalescing doctrine is untouched — a commit pushed in between
   * outranks the retry, the way it outranks anything that has not started.
   *
   * The cap (five attempts, the row's own) is where the platform stops and
   * a person looks: a commit that failed five times on this platform is
   * not going to pass on a sixth blind try, and the answer is a NEW
   * deployment with the code fixed, not a sixth attempt.
   */
  async retry(
    userId: string,
    projectId: string,
    deploymentId: string,
  ) {
    projectId = await this.checkAccessOrThrow(userId, projectId, [
      'developer',
      'admin',
      'owner',
    ]);
    const id = await this.resolveId(projectId, deploymentId);
    const deployment = await this.prisma.deployment.findUnique({
      where: { id },
    });
    if (!deployment) throw new NotFoundException('Deployment not found');
    if (deployment.status !== 'FAILED') {
      throw new BadRequestException(
        `Only a failed deployment can be retried — this one is ${deployment.status.toLowerCase()}.`,
      );
    }
    if ((deployment.attempt ?? 1) >= MAX_DEPLOYMENT_ATTEMPTS) {
      throw new BadRequestException(
        `This deployment has already used all ${MAX_DEPLOYMENT_ATTEMPTS} attempts. ` +
          `Retry gives the same commit another try on the same row; start a new ` +
          `deployment instead — with the code fixed.`,
      );
    }
    const attempt = (deployment.attempt ?? 1) + 1;
    await this.prisma.deployment.update({
      where: { id },
      data: {
        status: 'QUEUED',
        attempt,
        // The failed attempt's words stay on the timeline; the live row
        // starts attempt N+1 clean.
        failureReason: null,
        cancelRequestedAt: null,
        completedAt: null,
      },
    });
    await this.recordStage(
      id,
      'retry',
      `Retry — attempt ${attempt} of ${MAX_DEPLOYMENT_ATTEMPTS}`,
    );
    await this.eventService.emit(
      'deployments.deployment.retried',
      projectId,
      { deploymentId: id, attempt },
      {
        actorId: userId,
        actorType: 'user',
        resourceType: 'deployment',
        resourceId: id,
      },
    );
    // The row is back in the queue: whatever stands behind the lane moves
    // now, and the lane's occupant decides the retry's position.
    await this.eventService.emit(
      'deployments.deployment.queue-resume',
      projectId,
      { deploymentId: id, attempt },
      {
        actorId: userId,
        actorType: 'user',
        resourceType: 'deployment',
        resourceId: id,
      },
    );
    return this.get(userId, projectId, id);
  }

  /**
   * Finish a cutover the row is stuck in: the new container is probed the
   * way the build probed it, and when it answers, the flip runs — the
   * exact success path the live build would have run, from the same code.
   */
  async finalize(userId: string, projectId: string, deploymentId: string) {
    projectId = await this.checkAccessOrThrow(userId, projectId, [
      'admin',
      'owner',
    ]);
    const id = await this.resolveId(projectId, deploymentId);
    const deployment = await this.prisma.deployment.findUnique({
      where: { id },
    });
    if (!deployment || deployment.status !== 'DEPLOYING') {
      throw new BadRequestException(
        'Only a deployment in cutover (DEPLOYING) can be finalized',
      );
    }
    const probe = await this.state.probeCutover(id, projectId);
    if (!probe?.healthy) {
      throw new BadRequestException(
        `The new container ${probe?.containerName ?? '(unknown)'} is not answering its health check — ` +
          `there is no cutover to finish. Use cancel to clear it; the previous version keeps serving.`,
      );
    }
    await this.state.completeCutover(id, projectId, userId, probe.deploymentUrl);
    return this.get(userId, projectId, id);
  }

  /**
   * Promote a verified blue-green candidate by hand — the dashboard's
   * button, the verb a hold exists for. The candidate is probed the way
   * the build probed it, and when it answers, the SAME cutover the live
   * build would have run executes: the flip, the drain of the predecessor,
   * the lane release, the queue wake.
   *
   * It is deliberately narrower than `finalize`: `finalize` is the operator
   * override for a cutover that is stuck in flight, and any DEPLOYING row
   * qualifies. `promote` is a blue-green verb, and only a candidate that
   * is actually holding at `awaiting-promotion` qualifies — a row that is
   * still building or still verifying has nothing to promote yet.
   */
  async promote(userId: string, projectId: string, deploymentId: string) {
    projectId = await this.checkAccessOrThrow(userId, projectId, [
      'developer',
      'admin',
      'owner',
    ]);
    const id = await this.resolveId(projectId, deploymentId);
    const deployment = await this.prisma.deployment.findUnique({
      where: { id },
    });
    if (!deployment || deployment.status !== 'DEPLOYING') {
      throw new BadRequestException(
        'Only a deployment in cutover (DEPLOYING) can be promoted',
      );
    }
    if (deployment.stage !== 'awaiting-promotion') {
      throw new BadRequestException(
        'This deployment is not holding for promotion: it is still being verified, ' +
          'or it is already moving. Use finalize to force a stuck cutover, or wait ' +
          'for the candidate to finish its checks.',
      );
    }
    const probe = await this.state.probeCutover(id, projectId);
    if (!probe?.healthy) {
      throw new BadRequestException(
        `The candidate ${probe?.containerName ?? '(unknown)'} stopped answering its health check ` +
          `while it was holding — there is nothing to promote. Use cancel to discard it; ` +
          `the previous version keeps serving.`,
      );
    }
    await this.state.completeCutover(id, projectId, userId, probe.deploymentUrl);
    await this.eventService.emit(
      'deployments.deployment.promoted',
      projectId,
      { deploymentId: id, deploymentUrl: probe.deploymentUrl },
      {
        resourceType: 'deployment',
        resourceId: id,
        actorId: userId,
        actorType: 'user',
      },
    );
    return this.get(userId, projectId, id);
  }

  /** A waiting row cancelled: recorded, reasoned, lane woken. */
  private async cancelWaiting(
    deploymentId: string,
    projectId: string,
    reason: string,
  ): Promise<void> {
    await this.prisma.deployment.update({
      where: { id: deploymentId },
      data: { status: 'CANCELLED', completedAt: new Date(), failureReason: reason },
    });
    await this.recordStage(deploymentId, 'cancelled', reason);
    // A cancelled row owns no names either: attached hostnames go back to
    // the surviving version and the routers are republished.
    await this.state.releaseDomainOwnership(deploymentId, projectId);
    await this.eventService.emit(
      'deployments.deployment.cancelled',
      projectId,
      { deploymentId, reason },
      { resourceType: 'deployment', resourceId: deploymentId },
    );
    // The lane behind it just moved: whatever is waiting can go now.
    await this.eventService.emit(
      'deployments.deployment.queue-resume',
      projectId,
      { deploymentId },
      { resourceType: 'deployment', resourceId: deploymentId },
    );
  }

  /** A stuck cutover cancelled: the new container is removed, the previous version
   *  keeps serving, and the queue behind the lane wakes. */
  private async cancelDeploying(
    deploymentId: string,
    projectId: string,
    containerName: string | undefined,
    userId: string,
    reason?: string,
  ): Promise<void> {
    const recorded =
      reason ??
      (containerName
        ? `Cutover cancelled — the new container ${containerName} was not healthy and was removed; the previous version keeps serving`
        : 'Cutover cancelled — the previous version keeps serving');
    if (containerName) {
      await this.dockerLifecycle.teardown(containerName).catch((err) => {
        this.logger.warn(
          `[deployments] Cancel: tearing down ${containerName} failed: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      });
    }
    await this.prisma.deployment.update({
      where: { id: deploymentId },
      data: {
        status: 'CANCELLED',
        completedAt: new Date(),
        failureReason: recorded,
        // A pending in-build request, if one raced this cutover cancel, is
        // spent by the settle.
        cancelRequestedAt: null,
      },
    });
    await this.recordStage(deploymentId, 'cancelled', recorded);
    await this.state.releaseActivePointer(projectId, deploymentId);
    // The cutover was abandoned: the attached hostnames follow the
    // surviving version again, and the routers are republished.
    await this.state.releaseDomainOwnership(deploymentId, projectId);
    await this.eventService.emit(
      'deployments.deployment.cancelled',
      projectId,
      { deploymentId, reason: recorded },
      { actorId: userId, actorType: 'user', resourceType: 'deployment', resourceId: deploymentId },
    );
    await this.eventService.emit(
      'deployments.deployment.queue-resume',
      projectId,
      { deploymentId },
      { actorId: userId, actorType: 'user', resourceType: 'deployment', resourceId: deploymentId },
    );
  }

  private async recordStage(
    deploymentId: string,
    stage: string,
    reason: string,
  ): Promise<void> {
    const row = await this.prisma.deployment.findUnique({
      where: { id: deploymentId },
      select: { stageLog: true },
    });
    const log: { stage: string; at: string }[] = Array.isArray(row?.stageLog)
      ? (row!.stageLog as unknown as { stage: string; at: string }[])
      : [];
    log.push({ stage, at: new Date().toISOString() });
    await this.prisma.deployment.update({
      where: { id: deploymentId },
      data: {
        stage,
        stageLog: log as unknown as Prisma.InputJsonValue,
      },
    });
  }

  /**
   * The queue's read-only view for the dashboard's strip: the lane's
   * occupant and its lease, the scheduler's heartbeat, and the counts. A
   * poll moves nothing — it is the strip's answer to "is the queue
   * moving, and who is driving it".
   */
  async queue(userId: string, projectId: string) {
    projectId = await this.checkAccessOrThrow(userId, projectId);
    return this.state.queueSnapshot(projectId);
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

  /**
   * The one place the deployment's response shape is assembled. Everything
   * the API returns about a deployment — the list, the read, a create —
   * flows through here, so a new field lives in exactly one place.
   *
   * The extra fields say why the row is where it is:
   *  - `failureReason` / `triggerSource` / `stage` / `stageLog` — the row's
   *    own record of itself, written by the queue on every transition;
   *  - `buildDurationMs` — the build's own time, not the queue's;
   *  - `startedAt` — when the build started, read off the timeline;
   *  - `queuePosition` — where a waiting row stands, null when it does
   *    not wait;
   *  - `cutover` — a live probe of the in-flight flip (new container up?
   *    healthy? old one still serving? how long in cutover?), with a
   *    verdict: `progressing` inside the startup budget, `stuck` past it.
   *    Present only on a DEPLOYING row — the one state a probe can say
   *    something about.
   */
  private async formatDeployment(d: any, release?: any) {
    return {
      id: d.id,
      projectId: d.projectId,
      releaseId: d.releaseId || null,
      status: d.status?.toLowerCase(),
      deploymentUrl: d.deploymentUrl || null,
      rolledBackToId: d.rolledBackToId || null,
      // Why the row is where it is: the reason the runner (or the queue)
      // recorded, not a guess. Null when nothing needs explaining.
      failureReason: d.failureReason || null,
      // The kind of failure, when the failure recorded one: a retry
      // policy and the dashboard's chip both read the class.
      failureClass: d.failureClass || null,
      // How many times this commit has been tried on this row: 1 is the
      // original run, and the queue caps a retry at the constant below.
      attempt: d.attempt ?? 1,
      maxAttempts: MAX_DEPLOYMENT_ATTEMPTS,
      // Set when a cancel lands on a build that is still running: it takes
      // effect at the next stage boundary, and this is the row's own
      // record that it is on its way out.
      cancelRequestedAt: d.cancelRequestedAt || null,
      triggerSource: d.triggerSource || null,
      supersededBy: d.supersededById || null,
      retriedFrom: d.retriedFromId || null,
      // The last stage the row reached — the timeline's anchor.
      stage: d.stage || null,
      // Every stage transition, in order: the append-only timeline a
      // person reads. The UI never guesses a stage's start from this.
      stageLog: Array.isArray(d.stageLog) ? d.stageLog : [],
      createdAt: d.createdAt,
      // When the build actually started (its first real work), as read off
      // the timeline — queue wait is measured to this moment, and it is
      // null while the row is still only waiting.
      startedAt: this.stageStartedAt(d.stageLog),
      completedAt: d.completedAt || null,
      // The build's own duration — what the build took, not including queue
      // wait. Null until a build ran.
      buildDurationMs: release?.buildDurationMs ?? null,
      // Where the row stands in the queue, 1 being the head. Null for
      // every state that does not wait.
      queuePosition:
        d.status === 'QUEUED' ? await this.queuePosition(d) : null,
      // What a waiting row is ACTUALLY waiting on — computed live from the
      // lane at read time, never persisted: null when the lane is free or
      // the occupant has already settled. A settled deployment is not a
      // blocker, and rendering one is how the dashboard showed finished
      // work still "waiting for deployment … to finish".
      waitingFor: d.status === 'QUEUED' ? await this.waitingFor(d) : null,
      // The in-flight cutover, probed live: only a DEPLOYING row has a
      // cutover to look at.
      ...(d.status === 'DEPLOYING'
        ? { cutover: await this.describeCutover(d, release) }
        : {}),
      branch: release?.branch || null,
      commitSha: release?.commitSha || null,
      commitMessage: release?.commitMessage || null,
      imageTag: release?.imageTag || null,
      // Which env-var NAMES this build received (C6): the build-time pool
      // the build stage inlined, and the runtime pool that reaches the
      // container. Names only — values never ride this path, so a CLI
      // can confirm VITE_* inlining without disassembling the bundle.
      buildEnvKeys: d.buildEnvKeys ?? [],
      runtimeEnvKeys: d.runtimeEnvKeys ?? [],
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
      // Where the built image went — pushed (durable), skipped (no
      // registry on this platform, local-only by design), or failed
      // (a registry is reachable but the image did not reach it). Null
      // on rows that never reached the push, or predate it.
      registryPushStatus: release?.registryPushStatus || null,
      registryPushTag: release?.registryPushTag || null,
      registryPushReason: release?.registryPushReason || null,
    };
  }

  /**
   * The first non-waiting stage entry's timestamp — the moment the build
   * started, as the timeline records it, not as a guess from the row.
   * Null while the row has only been waiting.
   */
  private stageStartedAt(stageLog: unknown): string | null {
    if (!Array.isArray(stageLog)) return null;
    for (const entry of stageLog as Array<{ stage?: string; at?: string }>) {
      if (entry?.stage && entry.stage !== 'waiting') return entry.at ?? null;
    }
    return null;
  }

  /** How many rows wait ahead of this one: its position in the queue. */
  private async queuePosition(d: any): Promise<number> {
    const ahead = await this.prisma.deployment.count({
      where: {
        projectId: d.projectId,
        status: 'QUEUED',
        createdAt: { lt: d.createdAt },
      },
    });
    return ahead + 1;
  }

  /**
   * What a queued row is waiting on — the deployment that currently owns
   * the project's lane. Read live from the lane, not from any stored
   * "waiting for X" string: when the lane is empty or the occupant has
   * already settled, there is nothing to wait for, and the answer is
   * `null`, which is what lets the UI stop inventing a blocker for a row
   * whose queue should already be moving.
   */
  private async waitingFor(
    d: any,
  ): Promise<{
    deploymentId: string;
    status: string;
    stage: string | null;
    startedAt: string;
  } | null> {
    try {
      const lane = await this.prisma.projectSettings.findUnique({
        where: { projectId: d.projectId },
        select: { activeDeploymentId: true },
      });
      const occupantId = lane?.activeDeploymentId;
      if (!occupantId || occupantId === d.id) return null;
      const occupant = await this.prisma.deployment.findUnique({
        where: { id: occupantId },
        select: {
          id: true,
          status: true,
          stage: true,
          createdAt: true,
        },
      });
      if (!occupant) return null;
      // A settled occupant is not a blocker: the lane should be free and
      // the queue moving. Reporting it would be the stale message.
      if (
        ['SUCCESS', 'FAILED', 'CANCELLED', 'SUPERSEDED', 'STOPPED', 'ROLLED_BACK'].includes(
          occupant.status,
        )
      )
        return null;
      return {
        deploymentId: occupant.id,
        status: occupant.status.toLowerCase(),
        stage: occupant.stage ?? null,
        startedAt: occupant.createdAt.toISOString(),
      };
    } catch {
      // A read failure is "unknown blocker", not "blocked" — the UI shows
      // no invented reason.
      return null;
    }
  }

  /**
   * The cutover panel, built from a live probe — the same two questions the
   * recovery asks (new container up? answering?) plus one the operator
   * wants answered (is the old one still serving?), and the verdict: a
   * cutover inside its startup budget is `progressing`, past it is
   * `stuck`. A read endpoint never blocks on the budget — `probeOnce` is
   * a single check, and the verdict is arithmetic, not a wait.
   */
  private async describeCutover(
    d: any,
    release: any,
  ): Promise<{
    newContainer: { name: string; running: boolean; healthy: boolean };
    oldStillServing: boolean;
    waitingMs: number;
    verdict: 'progressing' | 'stuck';
  }> {
    const project = await this.prisma.project.findUnique({
      where: { id: d.projectId },
      select: { slug: true, type: true },
    });
    const profile = getProfile(project?.type || 'DOCKER');
    const port = release?.runtimePort ?? profile.defaultPort;
    const newName = deploymentContainerName(project?.slug ?? 'app', d.id);

    const probe = this.dockerCommand.probeOnce(
      newName,
      profile.healthCheckPath,
      port,
    );

    // Is the previous version still the one serving? The same lookup the
    // teardown makes: the newest SUCCESS row other than this one.
    const previous = await this.prisma.deployment.findFirst({
      where: {
        projectId: d.projectId,
        status: 'SUCCESS',
        id: { not: d.id },
      },
      orderBy: { createdAt: 'desc' },
      take: 1,
    });
    const oldName =
      previous && project?.slug
        ? deploymentContainerName(project.slug, previous.id)
        : null;
    const oldStillServing = oldName
      ? this.dockerCommand.containerRunning(oldName)
      : false;

    // How long the flip has been in flight: the timeline's own record of
    // when DEPLOYING started; a row from before the timeline keeps its
    // creation as the only honest fallback.
    const stageLog: Array<{ stage?: string; at?: string }> = Array.isArray(
      d.stageLog,
    )
      ? (d.stageLog as Array<{ stage?: string; at?: string }>)
      : [];
    const deployingAt =
      [...stageLog].reverse().find((e) => e?.stage === 'deploying')?.at ??
      (d.createdAt instanceof Date ? d.createdAt.toISOString() : d.createdAt);
    const waitingMs = Math.max(
      0,
      Date.now() - new Date(deployingAt).getTime(),
    );

    const buildConfig = await this.prisma.buildConfig.findUnique({
      where: { projectId: d.projectId },
    });
    const budgetMs =
      (buildConfig?.startupTimeoutSeconds ?? 120) * 1000 + 30_000;

    return {
      newContainer: {
        name: newName,
        running: probe.running,
        healthy: probe.healthy,
      },
      oldStillServing,
      waitingMs,
      verdict: waitingMs > budgetMs ? 'stuck' : 'progressing',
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
      // The replacement doctrine and its blue-green gates, as they stand:
      // defaults live in the schema (recreate, auto-promote, on-rollback),
      // so a config that never touched them still says what it will do.
      strategy: c.strategy ?? 'recreate',
      migrateCommand: c.migrateCommand || null,
      verifyCommand: c.verifyCommand || null,
      autoPromote: c.autoPromote ?? true,
      drainSeconds: c.drainSeconds ?? 30,
      rollbackWindowMinutes: c.rollbackWindowMinutes ?? 30,
      autoRollback: c.autoRollback ?? true,
      verificationWindowSeconds: c.verificationWindowSeconds ?? 600,
      verificationErrorRatePct: c.verificationErrorRatePct ?? 10,
      verificationMinSamples: c.verificationMinSamples ?? 20,
      resourceGuard: c.resourceGuard ?? 'wait',
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
    };
  }
}
