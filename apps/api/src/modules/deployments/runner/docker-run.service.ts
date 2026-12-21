import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DeploymentProfile, RuntimeEnv } from '../types/deployment-profile';
import { DockerLifecycleService } from './docker-lifecycle.service';
import { DockerBuildArgsService } from './docker-build-args.service';
import { DockerCommandService } from './docker-command.service';
import { deploymentContainerName } from './container-name';
import { PlatformHostnamesService } from '@/modules/domains/services/platform-hostnames.service';

export interface DeployResult {
  containerId: string;
  deploymentUrl: string;
  deployDurationMs: number;
  success: boolean;
  error?: string;
}

@Injectable()
export class DockerRunService {
  private readonly logger = new Logger(DockerRunService.name);

  constructor(
    private configService: ConfigService,
    private lifecycle: DockerLifecycleService,
    private buildArgs: DockerBuildArgsService,
    private cmd: DockerCommandService,
    private hostnames: PlatformHostnamesService,
  ) {}

  async deployContainer(opts: {
    imageTag: string;
    deploymentId: string;
    projectSlug: string;
    envVars: RuntimeEnv[];
    profile: DeploymentProfile;
    startupTimeoutSeconds: number;
    onLog: (line: string) => void;
    /** The port the app listens on, when the build provider detected it. */
    port?: number;
    /** The project's own memory ceiling (MB); absent means the platform default. */
    memoryLimitMb?: number;
    /** The project's own CPU ceiling (millicpus); absent means the platform default. */
    cpuLimitMillicpu?: number;
    /**
     * Blue-green: start the container INVISIBLE to the edge (no router
     * labels) so it runs next to production without a second router on
     * the same host. The flip, not this start, is what routes it.
     */
    exposeRoute?: boolean;
    /** The container's role label: 'candidate' or 'production'. */
    role?: 'candidate' | 'production';
    /**
     * Blue-green verification gate, first half: runs after the container
     * has started and BEFORE the health wait — the expand-phase migration
     * has to land before the new version's readiness is judged. A throw
     * fails the deployment; production is untouched.
     */
    beforeHealth?: (containerName: string, addLog: (line: string) => void) => Promise<void>;
    /**
     * Blue-green verification gate, second half: runs once the container is
     * healthy — the operator's smoke test. A throw fails the deployment.
     */
    afterHealth?: (containerName: string, addLog: (line: string) => void) => Promise<void>;
  }): Promise<DeployResult> {
    const {
      imageTag,
      deploymentId,
      projectSlug,
      envVars,
      profile,
      startupTimeoutSeconds,
      onLog,
    } = opts;
    const port = opts.port ?? profile.defaultPort;
    const startTime = Date.now();
    const containerName = deploymentContainerName(projectSlug, deploymentId);
    const domain = this.hostnames.defaultHost(projectSlug);
    const candidate = opts.exposeRoute === false;
    const logs: string[] = [];
    const addLog = (l: string) => {
      logs.push(l);
      onLog(l);
    };

    try {
      this.lifecycle.ensureNetwork();
      const runArgs = this.buildArgs.buildRunArgs({
        imageTag,
        containerName,
        projectSlug,
        envVars,
        profile,
        domain,
        // A generated first-level host, covered by the platform's wildcard
        // cert — answered by the entrypoint's defaultCertificate, no
        // per-host ACME issuance.
        wildcardDomain: true,
        port,
        memoryLimitMb: opts.memoryLimitMb,
        cpuLimitMillicpu: opts.cpuLimitMillicpu,
        exposeRoute: opts.exposeRoute,
        role: candidate ? 'candidate' : 'production',
      });
      addLog(`[runner] Starting container: ${containerName}`);
      if (candidate)
        addLog(
          `[runner] Candidate started UNROUTED — ${domain} still serves the previous version until the flip`,
        );
      else if (profile.requiresRoute)
        addLog(`[runner] Route: https://${domain} → port ${port}`);
      else
        addLog(
          `[runner] No route (${profile.label} does not require HTTP routing)`,
        );
      this.cmd.execDocker(runArgs);
      if (opts.beforeHealth) {
        // The gate's first half: before the candidate's readiness is
        // judged, the expand phase may still land — and a crash loop is
        // cheaper to call out now than after the health deadline.
        await opts.beforeHealth(containerName, addLog);
      }
      await this.assertContainerHealthy(opts, containerName, addLog);
      if (opts.afterHealth) {
        await opts.afterHealth(containerName, addLog);
      }
      const deploymentUrl = profile.requiresRoute ? `https://${domain}` : '';
      return {
        containerId: containerName,
        deploymentUrl,
        deployDurationMs: Date.now() - startTime,
        success: true,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      addLog(`[runner] Deploy error: ${msg}`);
      return {
        containerId: containerName,
        deploymentUrl: '',
        deployDurationMs: Date.now() - startTime,
        success: false,
        error: msg,
      };
    }
  }

  async redeployExistingImage(opts: {
    imageTag: string;
    deploymentId: string;
    projectSlug: string;
    projectType: string;
    envVars: RuntimeEnv[];
    profile: DeploymentProfile;
    startupTimeoutSeconds: number;
    onLog: (line: string) => void;
    /** The port the app listens on, when the build provider detected it. */
    port?: number;
    /** The project's own memory ceiling (MB); absent means the platform default. */
    memoryLimitMb?: number;
    /** The project's own CPU ceiling (millicpus); absent means the platform default. */
    cpuLimitMillicpu?: number;
  }): Promise<DeployResult> {
    const {
      imageTag,
      deploymentId,
      projectSlug,
      envVars,
      profile,
      startupTimeoutSeconds,
      onLog,
    } = opts;
    const port = opts.port ?? profile.defaultPort;
    const containerName = deploymentContainerName(projectSlug, deploymentId);
    const domain = this.hostnames.defaultHost(projectSlug);
    const startTime = Date.now();
    const logs: string[] = [];
    const addLog = (l: string) => {
      logs.push(l);
      onLog(l);
    };

    try {
      try {
        this.lifecycle.teardown(containerName);
      } catch {
        /* ignore */
      }
      this.lifecycle.ensureNetwork();
      const runArgs = this.buildArgs.buildRunArgs({
        imageTag,
        containerName,
        projectSlug,
        envVars,
        profile,
        domain,
        wildcardDomain: true,
        port,
        memoryLimitMb: opts.memoryLimitMb,
        cpuLimitMillicpu: opts.cpuLimitMillicpu,
      });
      addLog(`[runner] Rollback: re-running ${imageTag} (no rebuild)`);
      this.cmd.execDocker(runArgs);
      await this.assertContainerHealthy(opts, containerName, addLog);
      const deploymentUrl = profile.requiresRoute ? `https://${domain}` : '';
      return {
        containerId: containerName,
        deploymentUrl,
        deployDurationMs: Date.now() - startTime,
        success: true,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      addLog(`[runner] Rollback error: ${msg}`);
      return {
        containerId: containerName,
        deploymentUrl: '',
        deployDurationMs: Date.now() - startTime,
        success: false,
        error: msg,
      };
    }
  }

  /** Wait for health (HTTP services) or just confirm it started (workers/cron). */
  private async assertContainerHealthy(
    opts: {
      profile: DeploymentProfile;
      startupTimeoutSeconds: number;
      port?: number;
    },
    containerName: string,
    addLog: (l: string) => void,
  ) {
    const { profile, startupTimeoutSeconds } = opts;
    const port = opts.port ?? profile.defaultPort;
    if (profile.requiresHealthCheck) {
      addLog(
        `[runner] Waiting for container (timeout: ${startupTimeoutSeconds}s)…`,
      );
      const healthy = await this.cmd.waitForHealth(
        containerName,
        profile.healthCheckPath,
        port,
        startupTimeoutSeconds * 1000,
      );
      if (!healthy) {
        let containerLogs = '';
        try {
          containerLogs = this.cmd.exec(
            `docker logs ${containerName} 2>&1 | tail -20`,
          );
        } catch {
          /* ignore */
        }
        throw new Error(
          `Health check failed after ${startupTimeoutSeconds}s.\nPath: GET localhost:${port}${profile.healthCheckPath}\nLogs:\n${containerLogs}`,
        );
      }
      addLog(`[runner] Container is healthy`);
      return;
    }
    const status = this.cmd
      .exec(
        `docker inspect -f '{{.State.Running}}' ${containerName} 2>/dev/null`,
      )
      .trim();
    if (status !== 'true')
      throw new Error(
        `Container ${containerName} failed to start. Check docker logs.`,
      );
    addLog(`[runner] Container started (no health check for ${profile.label})`);
  }

  teardown(containerName: string) {
    return this.lifecycle.teardown(containerName);
  }
  restart(containerName: string) {
    return this.lifecycle.restart(containerName);
  }
  stop(containerName: string, timeoutSeconds?: number) {
    return this.lifecycle.stop(containerName, timeoutSeconds);
  }
}
