import { FidscriptClient } from '../client';
import {
  Deployment,
  DeploymentListResult,
  BuildConfig,
  BuildPlan,
  CreateDeploymentInput,
  DetectInput,
  WebhookDelivery,
  WebhookDeliveriesResult,
} from './deployments-types';

export type {
  Deployment,
  DeploymentListResult,
  BuildConfig,
  BuildPlan,
  CreateDeploymentInput,
  DetectInput,
  WebhookDelivery,
  WebhookDeliveriesResult,
};

export class DeploymentsModule {
  constructor(private client: FidscriptClient) {}

  async list(projectId: string, options?: { page?: number; limit?: number; status?: string }) {
    const params: Record<string, string> = {};
    if (options?.page) params.page = String(options.page);
    if (options?.limit) params.limit = String(options.limit);
    if (options?.status) params.status = options.status;
    return this.client.get<DeploymentListResult>(
      `/api/v1/projects/${projectId}/deployments`,
      params,
    );
  }

  async get(projectId: string, deploymentId: string) {
    return this.client.get<Deployment>(
      `/api/v1/projects/${projectId}/deployments/${deploymentId}`,
    );
  }

  async create(projectId: string, data: CreateDeploymentInput) {
    return this.client.post<Deployment>(
      `/api/v1/projects/${projectId}/deployments`,
      data,
    );
  }

  /**
   * Detect the framework/build plan for a repository without deploying.
   * Clones the repo shallowly, runs framework detection, returns the BuildPlan.
   */
  async detect(projectId: string, data: DetectInput) {
    return this.client.post<BuildPlan>(
      `/api/v1/projects/${projectId}/deployments/detect`,
      data,
    );
  }

  /**
   * Detect a repository BEFORE a project exists.
   *
   * The wizard shows the operator what the platform made of their code while
   * they are still choosing where the project lives. Only a github.com
   * repository is accepted here — any other git host is detected through the
   * project's own endpoint, once the project exists.
   */
  async detectRepository(data: DetectInput) {
    return this.client.post<BuildPlan>('/api/v1/deployments/detect', data);
  }

  async getLogs(projectId: string, deploymentId: string) {
    return this.client.get<{ logs: string }>(
      `/api/v1/projects/${projectId}/deployments/${deploymentId}/logs`,
    );
  }

  async stop(projectId: string, deploymentId: string) {
    return this.client.post<Deployment>(
      `/api/v1/projects/${projectId}/deployments/${deploymentId}/stop`,
    );
  }

  async restart(projectId: string, deploymentId: string) {
    return this.client.post<Deployment>(
      `/api/v1/projects/${projectId}/deployments/${deploymentId}/restart`,
    );
  }

  async destroy(projectId: string, deploymentId: string) {
    return this.client.delete<{ success: boolean }>(
      `/api/v1/projects/${projectId}/deployments/${deploymentId}`,
    );
  }

  async rollback(projectId: string, deploymentId: string, targetDeploymentId?: string) {
    return this.client.post<Deployment>(
      `/api/v1/projects/${projectId}/deployments/${deploymentId}/rollback`,
      targetDeploymentId ? { targetDeploymentId } : {},
    );
  }

  /**
   * Cancel a deployment that has not reached production: a queued one
   * becomes CANCELLED and the queue behind it moves; a stuck cutover is
   * finished when the new container is healthy, torn down when it is not
   * — the previous version keeps serving.
   */
  async cancel(projectId: string, deploymentId: string) {
    return this.client.post<Deployment>(
      `/api/v1/projects/${projectId}/deployments/${deploymentId}/cancel`,
    );
  }

  /**
   * Finish a cutover the row is stuck in: the new container is probed, and
   * when it answers, the flip completes and the lane releases.
   */
  async finalize(projectId: string, deploymentId: string) {
    return this.client.post<Deployment>(
      `/api/v1/projects/${projectId}/deployments/${deploymentId}/finalize`,
    );
  }

  async getBuildConfig(projectId: string) {
    return this.client.get<BuildConfig>(`/api/v1/projects/${projectId}/build-config`);
  }

  async updateBuildConfig(projectId: string, data: Partial<BuildConfig>) {
    return this.client.patch<BuildConfig>(`/api/v1/projects/${projectId}/build-config`, data);
  }

  /**
   * The project's GitHub webhook delivery record, newest first.
   *
   * Every push the edge saw — accepted and built, or dropped by the gate
   * (a duplicate, a wrong branch, auto-deploy off) — and, for the accepted
   * ones, the deployment it started and how that build ended. This is what
   * turns "the site is still on an old build" from a guess into a lookup:
   * a dropped delivery shows up here, with its outcome and reason.
   */
  async webhookDeliveries(projectId: string, options?: { limit?: number }) {
    const params: Record<string, string> = {};
    if (options?.limit) params.limit = String(options.limit);
    return this.client.get<WebhookDeliveriesResult>(
      `/api/v1/projects/${projectId}/webhooks/deliveries`,
      params,
    );
  }

  /**
   * The project's Git integration status — the push-to-deploy pipeline as
   * one read: is a GitHub account connected, is the webhook registered, is
   * auto-deploy on, and what commit is live.
   */
  async gitStatus(projectId: string) {
    return this.client.get<Record<string, unknown>>(
      `/api/v1/projects/${projectId}/git-integration`,
    );
  }

  /** Turn push-to-deploy on or off for the project's deploy branch. */
  async setAutoDeploy(projectId: string, enabled: boolean) {
    return this.client.patch<{ autoDeploy: boolean }>(
      `/api/v1/projects/${projectId}/auto-deploy`,
      { enabled },
    );
  }

  /**
   * Register the GitHub push webhook again — for when GitHub lost it (the
   * owner cleaned up their hooks, the repo was transferred, the token was
   * replaced). Idempotent: it drops the old registration and re-creates it.
   */
  async reconnectWebhook(projectId: string) {
    return this.client.post<{ hookId: number; repository: string }>(
      `/api/v1/projects/${projectId}/git-integration/webhook/reconnect`,
    );
  }
}