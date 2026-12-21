import { FidscriptClient } from '../client';

/** The Instant app behind a project. */
export interface InstantAppStatus {
  appId: string;
  title: string;
  status: string;
  createdAt: string;
}

/**
 * The configuration a deployed application needs to reach its data plane.
 *
 * The admin token is deliberately absent — it is the platform's credential,
 * not the application's. An application authenticates with its own user
 * token, and Instant evaluates its permission rules.
 */
export interface InstantClientConfig {
  apiHost: string;
  dashboardUrl: string;
  appId: string;
}

/**
 * The Instant data plane, as the platform reads it live: whether the probe
 * answered, the host, and the last flap. This is what an app (or its
 * operator) uses to tell "the data plane dropped" apart from "our bug".
 */
export interface InstantDataPlaneHealth {
  status: 'up' | 'down' | 'not-configured';
  latencyMs?: number;
  publicApiHost: string;
  container?: {
    name: string;
    running: boolean;
    health: string | null;
    restarts: number;
    startedAt: string | null;
  };
  /** The most recent down→up or up→down transition since the platform booted. */
  lastFlapAt: string | null;
  observingSince: string;
  checkedAt: string;
}

/**
 * The Instant BaaS — the project's data plane.
 *
 * Instant owns the application's tables, users, permissions and files. This
 * module is the operator's side of that seam: it provisions the app and
 * reports what a deployed application needs to talk to it.
 *
 * The application-facing half — `db.query`, `db.tx`, the realtime
 * subscription — is Instant's own SDK, not this one.
 */
export class InstantModule {
  constructor(private client: FidscriptClient) {}

  /** Whether Instant is available, whether the project has an app, and the
   *  data plane's own state (up/down + last flap) read live from the machine. */
  async get(projectId: string): Promise<{
    available: boolean;
    dashboardUrl: string;
    app: InstantAppStatus | null;
    envAppId?: string | null;
    mismatch?: boolean;
    dataPlane?: InstantDataPlaneHealth;
  }> {
    return this.client.get(`/api/v1/projects/${projectId}/instant`);
  }

  /**
   * The data plane's own health, for an application to poll: up/down, the
   * host, and its last flap. A sign-in route that starts 500ing can be
   * checked against this to say "the data plane dropped at T" instead of
   * guessing.
   */
  async dataPlaneHealth(projectId: string): Promise<InstantDataPlaneHealth> {
    return this.client.get(`/api/v1/projects/${projectId}/instant/health`);
  }

  /** Provision an Instant app for the project. */
  async provision(projectId: string, title?: string): Promise<InstantAppStatus> {
    return this.client.post(`/api/v1/projects/${projectId}/instant`, { title });
  }

  /** Delete the project's Instant app and everything in it. */
  async unlink(projectId: string): Promise<{ deleted: boolean }> {
    return this.client.delete(`/api/v1/projects/${projectId}/instant`);
  }

  /** The configuration a deployed application needs to reach its data plane. */
  async clientConfig(projectId: string): Promise<InstantClientConfig> {
    return this.client.get(`/api/v1/projects/${projectId}/instant/config`);
  }

  /**
   * The app's admin token, shown once — the credential the Instant CLI and
   * the bulk import run on. Owner/admin only.
   */
  async revealAdminToken(projectId: string): Promise<{
    appId: string;
    adminToken: string;
    note: string;
  }> {
    return this.client.get(`/api/v1/projects/${projectId}/instant/admin-token`);
  }

  /**
   * Replace the app's admin token. Instant kills the old one at the moment
   * this returns, but the platform keeps accepting the previous value on its
   * own routes (CLI, bulk import, count) for a grace window — so a rotation
   * no longer breaks everything at once. Pass `graceMinutes` to set it; the
   * response carries both tokens, the window, and when it closes.
   */
  async rotateAdminToken(
    projectId: string,
    graceMinutes?: number,
  ): Promise<{
    appId: string;
    adminToken: string;
    previousToken: string;
    graceMinutes: number;
    graceUntil: string | null;
    note: string;
  }> {
    return this.client.post(
      `/api/v1/projects/${projectId}/instant/admin-token/rotate`,
      graceMinutes === undefined ? {} : { graceMinutes },
    );
  }

  /**
   * The data plane's shape without its data — schema, attribute table and
   * permission rules. Recreate the far-side app from this, then move the
   * rows with `importRows`.
   */
  async exportSchema(projectId: string): Promise<{
    appId: string;
    schema: unknown;
    attrs: unknown;
    permissions: unknown;
  }> {
    return this.client.get(`/api/v1/projects/${projectId}/instant/export`);
  }

  /**
   * Bulk import: one batch of transact steps, written as the app's admin.
   * Steps are Instant's native admin transact vectors —
   * `["update","user","<uuid>",{…},{"upsert":true}]` and siblings
   * (`create`, `merge`, `link`, `unlink`, `delete`) — what the Instant
   * CLI's own import speaks. An `update` with `upsert` is idempotent per
   * row id, so a stopped import resumes by replaying the same file.
   */
  async importRows(
    projectId: string,
    steps: unknown[],
    adminToken?: string,
  ): Promise<{ appId: string; txId: string; steps: number }> {
    return this.client.post(`/api/v1/projects/${projectId}/instant/import`, {
      steps,
      ...(adminToken ? { adminToken } : {}),
    });
  }

  /**
   * The count of one entity's rows — the number an import is checked
   * against. The read is paged with `limit`, so a full page answers as a
   * floor (`complete: false`), not as the whole table.
   */
  async countEntity(
    projectId: string,
    entity: string,
    adminToken?: string,
    limit = 100_000,
  ): Promise<{ appId: string; entity: string; count: number; complete: boolean }> {
    return this.client.post(`/api/v1/projects/${projectId}/instant/count`, {
      entity,
      limit,
      ...(adminToken ? { adminToken } : {}),
    });
  }
}
