import { Module, forwardRef } from '@nestjs/common';
import { ProjectsModule } from '@/modules/projects/projects.module';
import { DeploymentsController } from './deployments.controller';
import { GithubWebhookController } from './controllers/github-webhook.controller';
import { GitIntegrationController } from './controllers/git-integration.controller';
import { DeploymentsService } from './deployments.service';
import { DeploymentCrudService } from './services/deployment-crud.service';
import { DeploymentRoutesService } from './services/deployment-routes.service';
import { DeploymentTunnelService } from './services/deployment-tunnel.service';
import { DeploymentDetectService } from './services/deployment-detect.service';
import { DeploymentDetectController } from './controllers/deployment-detect.controller';
import { ProjectEnvVarsService } from './services/project-env-vars.service';
import { GithubWebhookService } from './services/github-webhook.service';
import { GitIntegrationService } from './services/git-integration.service';
import { DeploymentIdentityService } from './services/deployment-identity.service';
import { DeploymentTeardownService } from './services/deployment-teardown.service';
import { BuildRunnerService } from './runner/build-runner.service';
import { DockerRunService } from './runner/docker-run.service';
import { DeploymentWorkerService } from './runner/deployment-worker.service';
import { DeploymentStateService } from './runner/deployment-state.service';
import { DeploymentLifecycleService } from './runner/deployment-lifecycle.service';
import { DeploymentRollbackService } from './runner/deployment-rollback.service';
import { DeploymentApplyService } from './runner/deployment-apply.service';
import { DockerLifecycleService } from './runner/docker-lifecycle.service';
import { DockerBuildArgsService } from './runner/docker-build-args.service';
import { DockerCommandService } from './runner/docker-command.service';
import { ShellRunnerService } from './runner/shell-runner.service';
import { BuildGovernorService } from './runner/build-governor.service';
import { ImageRegistryService } from './runner/image-registry.service';
import { BuildConcurrencyService } from './runner/build-concurrency.service';
import { DeploymentVerificationService } from './runner/deployment-verification.service';
import { DeploymentPromotionService } from './runner/deployment-promotion.service';
import { DeploymentMonitorService } from './runner/deployment-monitor.service';
import { DeploymentResourceGuardService } from './runner/deployment-resource-guard.service';
import { InstantModule } from '@/modules/instant/instant.module';
import { DeploymentGcService } from './runner/deployment-gc.service';
import { RegistryGcService } from './runner/registry-gc.service';
import { DockerfileBuildProvider } from './providers/dockerfile-build.provider';
import { NodeBuildpackProvider } from './providers/node-buildpack.provider';
import { BuildProviderFactory } from './providers/build-provider.factory';
import { DockerBuildWorkspaceService } from './providers/docker-build-workspace.service';
import { RegistryPackageOverlayService } from './runner/registry-package-overlay.service';
import { EnvDiscoveryService } from './env/discovery.service';
import { EnvValidationService } from './env/validation.service';
import { DeploymentEnvCheckService } from './services/deployment-env-check.service';
import { ObservabilityService } from './services/observability.service';
import { StorageModule } from '@/modules/storage/storage.module';
import { AppAuthModule } from '@/modules/app-auth/app-auth.module';
import { AuthModule } from '@/modules/auth/auth.module';
import { DomainsModule } from '@/modules/domains/domains.module';

@Module({
  // AppAuthModule gives us UserGithubService so the build pipeline can inject
  // the connected GitHub token when cloning private repos (detect + deploy).
  // The Instant module links a deployment to the project's data plane: the
  // application gets its Instant app id and hosts in its environment.
  imports: [
    InstantModule,
    StorageModule,
    // forwardRef: AppAuthModule reaches back to ProjectsModule, and
    // ProjectsModule reaches here (the purge path) — a hard import closes
    // the circle and the module graph fails to resolve.
    forwardRef(() => AppAuthModule),
    forwardRef(() => AuthModule),
    // When a deployment succeeds, its domains are verified immediately —
    // the certificate should not wait for the reconciliation schedule.
    forwardRef(() => DomainsModule),
    // The build-time env pool (C1): the build stage exports it into its
    // process environment. forwardRef: ProjectsModule already reaches back
    // here through the purge path.
    forwardRef(() => ProjectsModule),
  ],
  controllers: [
    DeploymentsController,
    GithubWebhookController,
    GitIntegrationController,
    DeploymentDetectController,
  ],
  providers: [
    DeploymentsService,
    DeploymentCrudService,
    DeploymentRoutesService,
    // Tunnel-aware publishing of deployment hosts (the durable "future apps
    // just work" path). No-ops when the tunnel is not configured on the host.
    DeploymentTunnelService,
    ProjectEnvVarsService,
    DeploymentDetectService,
    GithubWebhookService,
    GitIntegrationService,
    DeploymentIdentityService,
    DeploymentTeardownService,
    BuildRunnerService,
    DockerRunService,
    DeploymentWorkerService,
    DeploymentStateService,
    DeploymentLifecycleService,
    DeploymentRollbackService,
    DeploymentApplyService,
    DockerLifecycleService,
    DockerBuildArgsService,
    DockerCommandService,
    ShellRunnerService,
    BuildGovernorService,
    ImageRegistryService,
    BuildConcurrencyService,
    DeploymentGcService,
    // The durability registry's own retention: keeps it at the active set so
    // a fleet of apps cannot fill the disk with stale pushed builds.
    RegistryGcService,
    // Blue-green: the candidate's gate (crash-loop, expand phase, readiness,
    // smoke test) and the cutover's drain side (drained predecessors and
    // their rollback windows).
    DeploymentVerificationService,
    DeploymentPromotionService,
    // The blue-green watch window: reads the live host's availability,
    // 5xx share and container state after a promotion, and rolls back on
    // its own when the version breaks inside the window.
    DeploymentMonitorService,
    // The host's own veto on a candidate start: free memory + load decide
    // whether a double-run promotion may fit, per the project's policy.
    DeploymentResourceGuardService,
    DockerBuildWorkspaceService,
    // The project's chosen registry packages, merged into each build's
    // manifest — the write the platform makes next to its own Dockerfile.
    RegistryPackageOverlayService,
    // The environment layer: discovery and validation, shared by the
    // pre-flight endpoint and the runner gate — one engine, both voices.
    EnvDiscoveryService,
    EnvValidationService,
    // The advisory pre-flight: the gate's own check, run before a build
    // so the operator reads the misses without a failed deployment.
    DeploymentEnvCheckService,
    // The machine's own records read per project: the edge's request log
    // and the app's container logs, both held in the log store.
    ObservabilityService,
    DockerfileBuildProvider,
    NodeBuildpackProvider,
    BuildProviderFactory,
  ],
  exports: [
    DeploymentsService,
    DeploymentWorkerService,
    DeploymentCrudService,
    DeploymentRoutesService,
    GithubWebhookService,
    // The purge path (projects module) releases a project's domains and
    // webhook through the teardown, while the rows still exist.
    DeploymentTeardownService,
    BuildProviderFactory,
    // The applications module installs an application by running the
    // installer's own commands, and needs the same shell runner.
    ShellRunnerService,
  ],
})
export class DeploymentsModule {}
