import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '@/prisma/prisma.service';
import { EventService } from '@/modules/events/event.service';
import { BuildRunnerService } from './build-runner.service';
import { CryptoService } from '@/modules/crypto/crypto.service';
import { DeploymentIdentityService } from '../services/deployment-identity.service';
import { DeploymentRoutesService } from '../services/deployment-routes.service';
import { getProfile } from '../types/deployment-profile';

@Injectable()
export class DeploymentRollbackService {
  private readonly logger = new Logger(DeploymentRollbackService.name);

  constructor(
    private prisma: PrismaService,
    private eventService: EventService,
    private buildRunner: BuildRunnerService,
    private cryptoService: CryptoService,
    private identity: DeploymentIdentityService,
    private routes: DeploymentRoutesService,
  ) {}

  /**
   * Roll back to a chosen deployment, or — when no target is given — to the
   * previous successful one.
   *
   * `targetDeploymentId` is the deployment being rolled back FROM (the one
   * currently live). `rollbackToDeploymentId` is the one to roll back TO.
   * The dashboard's rollback picker, the SDK and the MCP tool all send the
   * target, but the endpoint used to drop it on the floor and always
   * rolled back to "the previous SUCCESS deployment" — so picking a
   * specific version did nothing.
   */
  async rollbackToPreviousImage(
    targetDeploymentId: string,
    userId: string,
    rollbackToDeploymentId?: string,
  ): Promise<void> {
    const target = await this.prisma.deployment.findUnique({
      where: { id: targetDeploymentId },
      include: { project: true, release: true },
    });
    if (!target) throw new Error('Deployment not found');
    if (target.status !== 'SUCCESS') throw new Error('Can only rollback successful deployments');

    const previous = rollbackToDeploymentId
      ? await this.prisma.deployment.findUnique({
          where: { id: rollbackToDeploymentId },
          include: { release: true },
        })
      : await this.prisma.deployment.findFirst({
          where: { projectId: target.projectId, status: 'SUCCESS', id: { not: targetDeploymentId }, createdAt: { lt: target.createdAt } },
          orderBy: { createdAt: 'desc' },
          include: { release: true },
        });
    if (!previous || !previous.release) throw new Error('No previous successful deployment to rollback to');
    if (previous.projectId !== target.projectId) throw new Error('The rollback target belongs to a different project');

    const projectType = target.project.type || 'DOCKER';
    const profile = getProfile(projectType);
    const projectEnv = await this.prisma.projectEnv.findMany({ where: { projectId: target.projectId } });
    const runtimeEnv = this.decryptEnvVars(projectEnv);
    const buildConfig = await this.prisma.buildConfig.findUnique({ where: { projectId: target.projectId } });
    const startupTimeout = buildConfig?.startupTimeoutSeconds ?? 120;

    const rollbackVersion = `rollback-${Date.now().toString(36)}`;
    const rollbackRelease = await this.prisma.release.create({
      data: {
        projectId: target.projectId,
        commitSha: previous.release.commitSha,
        branch: previous.release.branch,
        imageTag: previous.release.imageTag,
        version: rollbackVersion,
        createdBy: userId,
      },
    });

    const rollbackDeployment = await this.prisma.deployment.create({
      data: {
        projectId: target.projectId,
        releaseId: rollbackRelease.id,
        status: 'PENDING',
        rolledBackToId: target.id,
        // The rollback is the queue's own record of who started it: a
        // deliberate version change, not a push, and the row says which
        // deployment it moved back from.
        triggerSource: 'rollback',
        retriedFromId: target.id,
      },
    });

    const logs: string[] = [];
    const onLog = (line: string) => logs.push(line);
    const deployResult = await this.buildRunner.redeployExistingImage({
      imageTag: previous.release.imageTag,
      deploymentId: rollbackDeployment.id,
      projectSlug: target.project.slug,
      projectType,
      envVars: runtimeEnv,
      profile,
      startupTimeoutSeconds: startupTimeout,
      onLog,
    });

    await this.prisma.deployment.update({
      where: { id: rollbackDeployment.id },
      data: { status: deployResult.success ? 'SUCCESS' : 'FAILED', deploymentUrl: deployResult.deploymentUrl, completedAt: new Date() },
    });

    // What the redeploy said: it is the record a person reads for this
    // deployment, and it was sitting in a local array the whole time —
    // rollback deployments went out with empty logs, which is why the
    // detail page said "no log yet" for a build that had run.
    await this.prisma.release.update({
      where: { id: rollbackRelease.id },
      data: { buildLogs: logs.join('\n') },
    });

    // The rollback is a deliberate version change: when it succeeded, the
    // names follow it, the way a successful deployment's names do. A
    // FAILED rollback leaves production exactly where it was.
    if (deployResult.success) {
      // The rollback's version lives under the project's one identity —
      // the same row every push and deploy attached to. No second
      // identity, nothing new to initialize.
      await this.identity.establish(target.projectId, rollbackRelease.id);

      // The names that pointed at the deployment we rolled back from now
      // answer for the rolled-back version.
      await this.prisma.domain.updateMany({
        where: { projectId: target.projectId, deploymentId: { not: rollbackDeployment.id } },
        data: { deploymentId: rollbackDeployment.id },
      });
      await this.routes.sync();

      // The commit production runs again — the push gate's dedup key. A
      // push of the rolled-back commit is recognized as a duplicate, not
      // rebuilt.
      if (previous.release.commitSha) {
        await this.prisma.project.update({
          where: { id: target.projectId },
          data: { lastDeployedCommit: previous.release.commitSha },
        });
      }
    }

    await this.prisma.deployment.update({ where: { id: targetDeploymentId }, data: { status: 'ROLLED_BACK' } });

    await this.emit(rollbackDeployment.id, target.projectId, userId, 'deployments.deployment.succeeded', { deploymentUrl: deployResult.deploymentUrl, rolledBackToId: targetDeploymentId });
    await this.emit(targetDeploymentId, target.projectId, userId, 'deployments.deployment.rolled_back', { rollbackDeploymentId: rollbackDeployment.id });
  }

  private decryptEnvVars(envVars: { key: string; value: string }[]) {
    return envVars.map(({ key, value }) => {
      try { return { key, value: this.cryptoService.decrypt(value) }; } catch { return { key, value }; }
    });
  }

  private async emit(deploymentId: string, projectId: string, userId: string, type: string, payload: Record<string, any>) {
    await this.eventService.emit(
      type as any,
      projectId,
      { deploymentId, ...payload },
      { actorId: userId || undefined, actorType: 'user', resourceType: 'deployment', resourceId: deploymentId },
    );
  }
}
