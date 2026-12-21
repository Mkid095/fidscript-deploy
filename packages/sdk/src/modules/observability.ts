import { FidscriptClient } from '../client';

/**
 * What a project's app has been doing — read from the machine's own records.
 *
 * Two records, both the platform's:
 *
 * - **Requests** — the edge's (Traefik's) access log, held in Loki: every
 *   request the app answered, with the method, path, status, and how long
 *   it took. The overview is the summary; the events are the raw record a
 *   debugger reads.
 *
 * - **App logs** — the containers the project runs write to stdout, and
 *   the machine's log collector captures every one of them. The logs are
 *   read per project; one container name reads only that stream.
 */

export interface RequestEvent {
  at: string;
  method: string;
  path: string;
  host: string;
  status: number;
  durationMs: number;
}

export interface RequestRouteStat {
  method: string;
  path: string;
  count: number;
  errors: number;
  avgMs: number;
}

export interface RequestsOverview {
  sinceMinutes: number;
  total: number;
  byStatus: Record<string, number>;
  byMethod: Record<string, number>;
  avgMs: number;
  p95Ms: number;
  topRoutes: RequestRouteStat[];
  recentFailures: RequestEvent[];
  hosts: string[];
}

export interface RequestEventsResult {
  hosts: string[];
  events: RequestEvent[];
  sinceMinutes: number;
}

export interface AppLogLine {
  at: string;
  container: string;
  line: string;
}

export interface AppLogsResult {
  containers: string[];
  lines: AppLogLine[];
  sinceMinutes: number;
}

export class ObservabilityModule {
  constructor(private client: FidscriptClient) {}

  /**
   * What the project's app was asked over a window: total, by status
   * class, by method, route stats, and the recent failures.
   */
  async requests(
    projectId: string,
    options?: { sinceMinutes?: number },
  ): Promise<RequestsOverview> {
    const params: Record<string, unknown> = {};
    if (options?.sinceMinutes) params.since = options.sinceMinutes;
    return this.client.get<RequestsOverview>(
      `/api/v1/projects/${projectId}/observability/requests`,
      params,
    );
  }

  /**
   * The individual requests, newest first. `minStatus: 400` pulls the
   * failures — what a debug starts from. `method` pulls one method's
   * traffic.
   */
  async requestEvents(
    projectId: string,
    options?: {
      sinceMinutes?: number;
      limit?: number;
      minStatus?: number;
      method?: string;
    },
  ): Promise<RequestEventsResult> {
    const params: Record<string, unknown> = {};
    if (options?.sinceMinutes) params.since = options.sinceMinutes;
    if (options?.limit) params.limit = options.limit;
    if (options?.minStatus) params.minStatus = options.minStatus;
    if (options?.method) params.method = options.method;
    return this.client.get<RequestEventsResult>(
      `/api/v1/projects/${projectId}/observability/requests/events`,
      params,
    );
  }

  /** The containers the project is running — its log streams, by name. */
  async containers(projectId: string): Promise<string[]> {
    const res = await this.client.get<{ containers: string[] }>(
      `/api/v1/projects/${projectId}/observability/containers`,
    );
    return res.containers;
  }

  /**
   * The project's app logs, newest first, one line at a time with the
   * container it came from. A container name reads only that stream.
   */
  async logs(
    projectId: string,
    options?: {
      sinceMinutes?: number;
      limit?: number;
      container?: string;
    },
  ): Promise<AppLogsResult> {
    const params: Record<string, unknown> = {};
    if (options?.sinceMinutes) params.since = options.sinceMinutes;
    if (options?.limit) params.limit = options.limit;
    if (options?.container) params.container = options.container;
    return this.client.get<AppLogsResult>(
      `/api/v1/projects/${projectId}/observability/logs`,
      params,
    );
  }
}
