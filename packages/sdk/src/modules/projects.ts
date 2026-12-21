import { FidscriptClient } from '../client';
import type { Project, ProjectMember, EnvVar } from './projects-types';
import { paginate } from './projects-paginate';

export type { Project, ProjectMember, Organization, EnvVar } from './projects-types';

export class ProjectsModule {
  constructor(private client: FidscriptClient) {}

  async list(options?: { includeDeleted?: boolean }) {
    const params: Record<string, unknown> = {};
    if (options?.includeDeleted) params.includeDeleted = true;
    const res = await this.client.get<{ projects: Project[]; pagination: { page: number; limit: number; total: number; pages: number } }>('/api/v1/projects', params);
    return res;
  }

  listAll() {
    return paginate<Project>(this.client, '/api/v1/projects');
  }

  async get(id: string) {
    return this.client.get<Project>(`/api/v1/projects/${id}`);
  }

  async create(data: {
    name: string;
    type?: string;
    slug?: string;
    description?: string;
    /** The workspace (organization / team) the project belongs to. */
    organizationId?: string;
  }) {
    return this.client.post<Project>('/api/v1/projects', data);
  }

  async update(id: string, data: Partial<Project>) {
    return this.client.patch<Project>(`/api/v1/projects/${id}`, data);
  }

  async delete(id: string) {
    return this.client.delete(`/api/v1/projects/${id}`);
  }

  /** Request a purge verification code (sent to owner email) */
  async requestPurge(id: string) {
    return this.client.post<{ success: boolean; expiresAt: string; message: string }>(`/api/v1/projects/${id}/request-purge`);
  }

  /** Permanently delete a soft-deleted project after email verification */
  async purge(id: string, code: string) {
    return this.client.post<{ success: boolean }>(`/api/v1/projects/${id}/purge`, { code });
  }

  /** Restore a soft-deleted project */
  async restore(id: string) {
    return this.client.post<{ success: boolean }>(`/api/v1/projects/${id}/restore`);
  }

  // Members
  async listMembers(projectId: string) {
    const res = await this.client.get<{ members: ProjectMember[] }>(`/api/v1/projects/${projectId}/members`);
    return res.members;
  }

  async addMember(projectId: string, email: string, role: string) {
    return this.client.post(`/api/v1/projects/${projectId}/members`, { email, role });
  }

  async removeMember(projectId: string, userId: string) {
    return this.client.delete(`/api/v1/projects/${projectId}/members/${userId}`);
  }

  /** Change a member's role. Owner-only. */
  async updateMemberRole(projectId: string, userId: string, role: 'admin' | 'developer' | 'viewer') {
    return this.client.patch<ProjectMember>(`/api/v1/projects/${projectId}/members/${userId}`, { role });
  }

  // Env vars — endpoint path is /env-vars (controller route), NOT /env.
  async getEnvVars(projectId: string) {
    const res = await this.client.get<{ envVars: EnvVar[] }>(`/api/v1/projects/${projectId}/env-vars`);
    return res.envVars;
  }

  /** Upsert env vars. The controller DTO expects an array of {key, value} items. */
  async setEnvVars(projectId: string, envVars: Record<string, string>) {
    const items = Object.entries(envVars).map(([key, value]) => ({ key, value }));
    return this.client.put(`/api/v1/projects/${projectId}/env-vars`, { envVars: items });
  }

  /** Delete a single env var by key. */
  async deleteEnvVar(projectId: string, key: string) {
    return this.client.delete(`/api/v1/projects/${projectId}/env-vars/${encodeURIComponent(key)}`);
  }

  // Build-time env pool (C1): what the BUILD step inlines into the
  // bundle (VITE_* and friends). Same shapes as the runtime pool, one
  // different consumer — the build stage, not the running container.
  async getBuildEnvVars(projectId: string) {
    const res = await this.client.get<{ envVars: EnvVar[] }>(`/api/v1/projects/${projectId}/build-env`);
    return res.envVars;
  }

  /** Upsert build-time env vars (same {key, value} item shape). */
  async setBuildEnvVars(projectId: string, envVars: Record<string, string>) {
    const items = Object.entries(envVars).map(([key, value]) => ({ key, value }));
    return this.client.put(`/api/v1/projects/${projectId}/build-env`, { envVars: items });
  }

  /** Delete a single build-time env var by key. */
  async deleteBuildEnvVar(projectId: string, key: string) {
    return this.client.delete(`/api/v1/projects/${projectId}/build-env/${encodeURIComponent(key)}`);
  }

  // API Keys
  async listApiKeys(projectId: string) {
    const res = await this.client.get<{ apiKeys: Array<{ id: string; name: string; createdAt: string }> }>(
      `/api/v1/projects/${projectId}/api-keys`,
    );
    return res.apiKeys;
  }

  async createApiKey(projectId: string, name: string, permissions?: string[]) {
    return this.client.post<{ apiKey: { id: string }; key: string }>(`/api/v1/projects/${projectId}/api-keys`, {
      name,
      permissions,
    });
  }

  async revokeApiKey(projectId: string, keyId: string) {
    return this.client.delete(`/api/v1/projects/${projectId}/api-keys/${keyId}`);
  }

  // Invitations
  async listInvitations(projectId: string) {
    return this.client.get(`/api/v1/projects/${projectId}/invitations`);
  }

  async invite(projectId: string, email: string, role: string) {
    return this.client.post(`/api/v1/projects/${projectId}/invitations`, { email, role });
  }

  async acceptInvitation(token: string) {
    return this.client.post(`/api/v1/invitations/accept`, { token });
  }

  async revokeInvitation(projectId: string, invitationId: string) {
    return this.client.delete<void>(`/api/v1/projects/${projectId}/invitations/${invitationId}`);
  }

  // Events (PREREQ-PROJ-3)
  async getEvents(projectId: string, limit = 20) {
    return this.client.get<unknown[]>(`/api/v1/projects/${projectId}/events`, { limit });
  }
}
