import { Injectable, Logger } from '@nestjs/common';
import { BuildProvider, BuildResult } from '../providers/build-provider.interface';
import { getProfile } from '../types/deployment-profile';
import { DockerRunService } from './docker-run.service';
import { ImageRegistryService } from './image-registry.service';
import { DockerBuildWorkspaceService } from '../providers/docker-build-workspace.service';
import { RegistryPackageOverlayService } from './registry-package-overlay.service';
import { RuntimeEnv } from '../types/deployment-profile';
import { EnvDiscoveryService } from '../env/discovery.service';
import { EnvValidationService } from '../env/validation.service';
import { BuildGovernorService } from './build-governor.service';
import type { AvailableVar, ValidationSnapshot } from '../env/validation.service';
import type { EnvEnvironment, EnvGateMode, EnvRequirement, EnvValidationResult } from '../env/types';
import { envFailureSummary, envReportLines } from '../env/types';
export { RuntimeEnv } from '../types/deployment-profile';

/**
 * The error string a boundary-cancelled pipeline returns. The state service
 * recognises it and settles the row as CANCELLED — a deliberate stop —
 * instead of FAILED, which is what a real failure reads as.
 */
export const CANCELLED_AT_BOUNDARY = 'CANCELLED_AT_BOUNDARY';

export interface BuildAndDeployOptions {
  deploymentId: string;
  releaseId: string;
  projectId: string;
  projectSlug: string;
  projectType: string;
  source: { type: 'git' | 'archive'; url?: string; branch?: string; credentials?: string; dockerfilePath?: string; sha?: string; archiveBucketId?: string; archiveObjectKey?: string };
  envVars: RuntimeEnv[];
  /**
   * The project's build-time pool (C1), decrypted by the caller: exported
   * into the build stage's process environment so a bundler can inline it.
   */
  buildEnvVars?: RuntimeEnv[];
  startupTimeoutSeconds: number;
  /** Monorepo app root (e.g. "apps/web") — passed to NodeBuildpackProvider for turbo monorepos */
  buildTarget?: string;
  /**
   * The commands, the port, and the resource ceilings the person set, when
   * they did. Absent fields mean "what the repository says" (or the
   * platform's own ceiling) — the buildpack's own detection stands, and a
   * deployment that nobody configured still works.
   */
  buildOverrides?: {
    installCommand?: string;
    buildCommand?: string;
    startCommand?: string;
    port?: number;
    memoryLimitMb?: number;
    cpuLimitMillicpu?: number;
  };
  /**
   * The environment gate's inputs, all from the caller's own read of the
   * configuration — one snapshot, so the check validates exactly what the
   * build will run on, and the report can say which commit and which
   * BuildConfig revision it ran against.
   */
  envGate?: EnvGateMode;
  /** The operator's own requirements manifest (BuildConfig.envRequirements). */
  envRequirements?: EnvRequirement[] | null;
  /**
   * The legacy names-only list (BuildConfig.requiredEnvVars). Names only,
   * always enforced in every gate mode: a gate is a dial on discovery,
   * not a switch on what the operator wrote down.
   */
  requiredEnvVars?: string[];
  /**
   * The available variables in precedence order (project < environment <
   * deployment), scope-labeled. Validation reads this; the build reads
   * `envVars`. The caller builds both from the same merge, so they cannot
   * drift.
   */
  availableVars?: AvailableVar[];
  /** The release's source SHA, when the source is git. */
  commitSha?: string;
  /** The BuildConfig id + updatedAt the gate ran against. */
  configRevision?: string;
  /** The environment the check runs for. */
  environment?: EnvEnvironment;
  /**
   * Blue-green: start the candidate INVISIBLE to the edge — no router
   * labels, so it runs next to production without a second router on the
   * same host. The cutover's flip, not the start, is what routes it.
   */
  exposeRoute?: boolean;
  /** Blue-green: the container's role label. */
  containerRole?: 'candidate' | 'production';
  /**
   * Blue-green verification gates: the expand phase (and the crash-loop
   * call) run between the container's start and its health wait; the smoke
   * test runs once it is healthy. A throwing gate fails the deployment and
   * production is untouched.
   */
  beforeHealth?: (containerName: string, onLog: (line: string) => void) => Promise<void>;
  afterHealth?: (containerName: string, onLog: (line: string) => void) => Promise<void>;

  onLog: (line: string) => void;
  /**
   * Called after the image is built and before the container is started,
   * so the caller can move the deployment into its DEPLOYING state. The
   * status existed in the enum and was read by the lifecycle service, but
   * nothing ever wrote it — a deployment jumped straight from BUILDING to
   * SUCCESS or FAILED.
   */
  onDeploy?: () => Promise<void>;
  /**
   * In-build cancellation, at stage boundaries: the state service passes
   * a checker over the row's `cancel_requested_at`. The runner asks it at
   * two points — after the source is fetched, before the heavy work, and
   * after the image is exported, before the container starts — and when it
   * answers `cancelled` the pipeline stops AT that boundary: nothing
   * behind it runs, the workspace cleans up in the existing finally, and
   * production is untouched. The error it returns is the sentinel the
   * state service recognises and settles as a cancellation, not a
   * failure.
   */
  cancelCheck?: () => Promise<'cancelled' | null>;
}

@Injectable()
export class BuildRunnerService {
  private readonly logger = new Logger(BuildRunnerService.name);

  constructor(
    private dockerRun: DockerRunService,
    private workspace: DockerBuildWorkspaceService,
    private registry: ImageRegistryService,
    private registryPackages: RegistryPackageOverlayService,
    private envDiscovery: EnvDiscoveryService,
    private envValidation: EnvValidationService,
    private buildGovernor: BuildGovernorService,
  ) {}

  async buildAndDeploy(
    provider: BuildProvider,
    opts: BuildAndDeployOptions,
  ): Promise<{
    buildResult: BuildResult;
    deployResult: ReturnType<DockerRunService['deployContainer']> extends Promise<infer R> ? R : never;
    /** The environment gate's report, when the gate ran. */
    envValidation?: EnvValidationResult;
  }> {
    const { deploymentId, releaseId, projectSlug, projectType, source, envVars, buildEnvVars, startupTimeoutSeconds, onLog } = opts;

    const { PrismaService } = await import('../../../prisma/prisma.service');
    const prisma = new PrismaService();
    const release = await prisma.release.findUnique({ where: { id: releaseId } });
    if (!release) throw new Error(`Release ${releaseId} not found`);
    const releaseVersion = release.version;

    const profile = getProfile(projectType);
    this.logger.log(`[runner] Profile ${projectType}: route=${profile.requiresRoute} hc=${profile.requiresHealthCheck}`);

    // Workspace lifecycle is owned by the runner: prepare once, fetch the
    // source into it, share it between validate() and build(), and clean up.
    const ws = this.workspace.prepareWorkspace();
    try {
      await this.fetchSource(source, ws, opts.projectId);

      // The project's chosen registry packages, merged into this build's
      // manifest — the platform's own write, next to the Dockerfile and
      // the .npmrc it already writes here. A project without choices is a
      // no-op; the repository is never touched.
      const overlay = await this.registryPackages.apply({
        projectId: opts.projectId,
        workspace: ws,
        buildTarget: opts.buildTarget,
        onLog: (line) => this.log(onLog, line),
      });

      // The first cancel boundary: the source is in and the gate will run,
      // but the heavy work — validate, build, push — has not started. A
      // cancel that lands here costs nothing but the fetch.
      const cancelledEarly = await this.cancelAtBoundary(opts, null);
      if (cancelledEarly) return cancelledEarly;

      // ── The environment gate ─────────────────────────────────────────────
      // The check runs on the same configuration the build will run on: one
      // snapshot (the merged variables, this commit, this BuildConfig
      // revision), discovered and validated, and the answer is what the
      // report carries. A failure stops HERE — before the build, before a
      // container, before the active deployment is ever touched — so a
      // deployment that cannot pass its environment check never replaces a
      // healthy one.
      const envValidation = await this.runEnvGate(provider, opts, ws);
      for (const line of envReportLines(envValidation)) this.log(onLog, line);
      if (!envValidation.ok) {
        const error = envFailureSummary(envValidation);
        return {
          buildResult: {
            imageTag: '',
            buildDurationMs: 0,
            buildLogs: envValidation.errors.map((e) => e.message).join('\n'),
            success: false,
            error,
          },
          deployResult: { containerId: '', deploymentUrl: '', deployDurationMs: 0, success: false, error },
          envValidation,
        };
      }

      // Validate
      this.log(onLog, `[runner] Validating source with ${provider.name} provider…`);
      await provider.validate({
        deploymentId, releaseId, projectId: opts.projectId, projectSlug, projectType, releaseVersion,
        source, ...this.overridesFor(opts), buildTarget: opts.buildTarget,
        envVars, buildEnvVars: buildEnvVars ?? [], onLog, workspace: ws,
      });

      // Build
      //
      // The governor caps the build's BuildKit container(s) live (CPU +
      // memory) so a build can never again starve the API and the running
      // customer apps — it is released the moment the build step ends.
      await this.buildGovernor.activate();
      this.log(onLog, `[runner] Building image…`);
      let buildResult: BuildResult;
      try {
        buildResult = await provider.build({
          deploymentId, releaseId, projectId: opts.projectId, projectSlug, projectType, releaseVersion,
          source, ...this.overridesFor(opts), buildTarget: opts.buildTarget,
          envVars, buildEnvVars: buildEnvVars ?? [], onLog, workspace: ws,
        });
      } finally {
        await this.buildGovernor.deactivate();
      }

      if (!buildResult.success) {
        return { buildResult, deployResult: { containerId: '', deploymentUrl: '', deployDurationMs: 0, success: false, error: buildResult.error }, envValidation };
      }

      this.log(onLog, `[runner] Build succeeded in ${buildResult.buildDurationMs}ms`);

      // The merged packages are now what the running application carries.
      if (overlay.merged.length > 0) {
        try {
          await this.registryPackages.markMerged(opts.projectId, overlay.merged);
        } catch (err) {
          // The deployment is not made to fail by a bookkeeping miss: the
          // build is the fact, the row is the note about it.
          this.logger.warn(`[registry] Could not record the merge: ${(err as Error).message}`);
        }
      }

      // Store the image durably, and say what happened — the outcome is
      // recorded on the release row, so a success that never stored its
      // image is no longer indistinguishable from one that did.
      //
      // A built image lives in the host's Docker daemon and nowhere else;
      // if that storage is pruned, a rollback or a second node pulls a tag
      // that exists nowhere. The registry is optional, but once one is
      // REACHABLE, a failed push is not a warning: the deployment cannot
      // claim to be durable, and it is not the platform's job to guess
      // that it may. It fails, loudly, with the reason on the row.
      const pushResult = await this.registry.publish(buildResult.imageTag);
      if (pushResult.status === 'pushed') {
        this.log(onLog, `[runner] Pushed ${pushResult.tag}`);
      } else if (pushResult.status === 'skipped') {
        this.log(onLog, `[runner] Registry push skipped — ${pushResult.reason}`);
      } else {
        // A registry is there and the image is not in it. The container
        // that would run is not what a person would deploy: it would have
        // to be rebuilt on another node, or survive a daemon prune.
        this.log(onLog, `[runner] Registry push failed — ${pushResult.reason}`);
      }
      await prisma.release
        .update({
          where: { id: releaseId },
          data: {
            registryPushStatus: pushResult.status,
            registryPushTag: pushResult.tag ?? null,
            registryPushReason: pushResult.reason ?? null,
          },
        })
        .catch((err) => this.logger.warn(`[runner] Could not record the registry push outcome: ${(err as Error).message}`));

      if (pushResult.status === 'failed') {
        return {
          buildResult: { ...buildResult, success: false, error: `The built image could not be pushed to the registry: ${pushResult.reason}` },
          deployResult: { containerId: '', deploymentUrl: '', deployDurationMs: 0, success: false, error: pushResult.reason },
          envValidation,
        };
      }

      // The second cancel boundary: the image exists (and, when a registry
      // is there, is in it), but no container has started and production
      // is exactly as it was a moment ago. Stopping here keeps the
      // expensive result and spends none of the rest.
      const cancelledLate = await this.cancelAtBoundary(opts, envValidation);
      if (cancelledLate) return cancelledLate;

      // Deploy
      if (opts.onDeploy) await opts.onDeploy();
      const deployResult = await this.dockerRun.deployContainer({
        imageTag: buildResult.imageTag, deploymentId, projectSlug, envVars, profile, startupTimeoutSeconds, onLog,
        // The person's own port wins over both the provider's detection and
        // the profile's guess — they said what the application listens on.
        port: opts.buildOverrides?.port ?? buildResult.port,
        // The project's own ceilings, when set; otherwise the platform's.
        memoryLimitMb: opts.buildOverrides?.memoryLimitMb,
        cpuLimitMillicpu: opts.buildOverrides?.cpuLimitMillicpu,
        // Blue-green: the candidate starts unrouted and gated; the recreate
        // path carries none of these and is byte-identical to before.
        exposeRoute: opts.exposeRoute,
        role: opts.containerRole,
        beforeHealth: opts.beforeHealth,
        afterHealth: opts.afterHealth,
      });

      return { buildResult, deployResult, envValidation };
    } finally {
      this.workspace.cleanupWorkspace(ws);
    }
  }

  /**
   * The environment gate.
   *
   * One snapshot: the source tree just fetched, the variables the
   * deployment will run on, the commit and the BuildConfig revision. The
   * discovery and the validation both read it, so the check validates
   * exactly the configuration the build will use — it cannot validate one
   * version and build with another.
   */
  private async runEnvGate(
    provider: BuildProvider,
    opts: BuildAndDeployOptions,
    workspace: string,
  ): Promise<EnvValidationResult> {
    const framework = await provider.detectFrameworkId?.(workspace);

    // The operator's own word, last and winning: the manifest, and the
    // legacy names-only list — both enforced in every gate mode, because
    // a gate is a dial on discovery, not a switch on what the operator
    // wrote down.
    const manifest: EnvRequirement[] = [
      ...(Array.isArray(opts.envRequirements) ? opts.envRequirements : []),
      ...(opts.requiredEnvVars ?? []).map(
        (key): EnvRequirement => ({
          key,
          source: 'build config',
          classification: 'required',
          required: true,
          stage: 'both',
          visibility: 'internal',
        }),
      ),
    ];

    const discovery = this.envDiscovery.discover({
      workspace,
      buildTarget: opts.buildTarget,
      framework,
      manifest: manifest.length > 0 ? manifest : null,
    });

    // What the deployment will have: the caller's scoped merge when it
    // carried one, else the build's own variables, single-scoped.
    const available =
      opts.availableVars ??
      opts.envVars.map((e) => ({ key: e.key, value: e.value, source: 'deployment' }));

    return this.envValidation.validate({
      requirements: discovery.requirements,
      available,
      gate: opts.envGate ?? 'fail',
      environment: opts.environment ?? 'production',
      ...(framework ? { framework } : {}),
      service: opts.buildTarget ?? 'root',
      ...(opts.commitSha ? { commitSha: opts.commitSha } : {}),
      ...(opts.configRevision ? { configRevision: opts.configRevision } : {}),
      ...(discovery.missingEnvFiles.length ? { missingEnvFiles: discovery.missingEnvFiles } : {}),
    });
  }

  /**
   * The overrides as build-context fields. Only the fields the person
   * actually set are carried — an absent field lets the provider's own
   * detection stand.
   */
  private overridesFor(opts: BuildAndDeployOptions): {
    buildCommand?: string;
    installCommand?: string;
    startCommand?: string;
    port?: number;
    outputDirectory?: undefined;
  } {
    const o = opts.buildOverrides;
    if (!o) return { buildCommand: undefined, outputDirectory: undefined };
    return {
      ...(o.buildCommand?.trim() ? { buildCommand: o.buildCommand.trim() } : {}),
      ...(o.installCommand?.trim() ? { installCommand: o.installCommand.trim() } : {}),
      ...(o.startCommand?.trim() ? { startCommand: o.startCommand.trim() } : {}),
      ...(o.port ? { port: o.port } : {}),
    };
  }

  /**
   * Fetch the deployment source into the workspace. Encapsulates the same
   * git / archive dispatch that the build providers used to do internally
   * before workspace ownership moved up to the runner.
   */
  private async fetchSource(
    source: BuildAndDeployOptions['source'],
    workspace: string,
    projectId: string,
  ): Promise<void> {
    if (source.type === 'git') {
      await this.workspace.fetchGitSource({
        url: source.url!,
        branch: source.branch || 'main',
        credentials: source.credentials,
        workspace,
        commitSha: source.sha,
      });
      return;
    }
    if (source.type === 'archive') {
      if (!source.archiveBucketId || !source.archiveObjectKey) {
        throw new Error('Archive source requires bucketId and objectKey.');
      }
      await this.workspace.fetchArchiveSource({
        projectId,
        bucketId: source.archiveBucketId,
        objectKey: source.archiveObjectKey,
        workspace,
      });
      return;
    }
    throw new Error(`Unsupported source type: ${(source as any).type}`);
  }

  async redeployExistingImage(opts: Parameters<DockerRunService['redeployExistingImage']>[0] & { projectType: string }) {
    return this.dockerRun.redeployExistingImage(opts);
  }

  async teardown(containerName: string) { return this.dockerRun.teardown(containerName); }

  /**
   * Ask the cancel checker, and — when it says stop — build the early
   * return the caller is waiting for. The shape is the pipeline's own
   * failure shape carrying the sentinel error, so a stop at either
   * boundary reads the same way to the state service: no container,
   * production untouched, the row settles as a cancellation.
   */
  private async cancelAtBoundary(
    opts: BuildAndDeployOptions,
    envValidation: EnvValidationResult | null,
  ): Promise<
    | { buildResult: BuildResult; deployResult: { containerId: string; deploymentUrl: string; deployDurationMs: number; success: boolean; error?: string }; envValidation?: EnvValidationResult }
    | undefined
  > {
    if (!opts.cancelCheck) return undefined;
    if ((await opts.cancelCheck()) !== 'cancelled') return undefined;
    const error = CANCELLED_AT_BOUNDARY;
    this.log(opts.onLog, `[runner] ${error} — the cancel request takes effect at this boundary; production is untouched`);
    return {
      buildResult: { imageTag: '', buildDurationMs: 0, buildLogs: '', success: false, error },
      deployResult: { containerId: '', deploymentUrl: '', deployDurationMs: 0, success: false, error },
      ...(envValidation ? { envValidation } : {}),
    };
  }
  async restart(containerName: string) { return this.dockerRun.restart(containerName); }
  async stop(containerName: string) { return this.dockerRun.stop(containerName); }

  private log(onLog: (line: string) => void, msg: string): void {
    this.logger.log(msg);
    onLog(msg);
  }
}
