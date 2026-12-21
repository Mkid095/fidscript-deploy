import { browserApi } from './browser';

/**
 * What a project's app has been doing, read from the machine's own records.
 *
 * The request record is the edge's access log; the app logs are the
 * containers' stdout. Both live in the log store, and the API reads them
 * per project — the page only ever shows what the machine said.
 *
 * The reads go through the browser proxy, which carries the session: the
 * project's own pages read their own record, no token ever reaches the
 * page.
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

/** The summary read: total, by status class, by method, route stats, recent failures. */
export async function getRequestsOverview(
  projectId: string,
  sinceMinutes = 60,
): Promise<RequestsOverview | null> {
  try {
    return await browserApi.get<RequestsOverview>(
      `/projects/${projectId}/observability/requests?since=${sinceMinutes}`,
    );
  } catch {
    return null;
  }
}

/** The individual requests, newest first; a status floor pulls the failures. */
export async function getRequestEvents(
  projectId: string,
  opts: {
    sinceMinutes?: number;
    limit?: number;
    minStatus?: number;
    method?: string;
  } = {},
): Promise<{ hosts: string[]; events: RequestEvent[]; sinceMinutes: number }> {
  const params = new URLSearchParams();
  params.set('since', String(opts.sinceMinutes ?? 60));
  params.set('limit', String(opts.limit ?? 50));
  if (opts.minStatus) params.set('minStatus', String(opts.minStatus));
  if (opts.method) params.set('method', opts.method);
  try {
    return await browserApi.get<{
      hosts: string[];
      events: RequestEvent[];
      sinceMinutes: number;
    }>(
      `/projects/${projectId}/observability/requests/events?${params.toString()}`,
    );
  } catch {
    return { hosts: [], events: [], sinceMinutes: opts.sinceMinutes ?? 60 };
  }
}

/** The project's running containers — its log streams, by name. */
export async function getProjectContainers(
  projectId: string,
): Promise<string[]> {
  try {
    const res = await browserApi.get<{ containers: string[] }>(
      `/projects/${projectId}/observability/containers`,
    );
    return res.containers;
  } catch {
    return [];
  }
}

/** The project's app logs, newest first. A container reads only its own stream. */
export async function getProjectAppLogs(
  projectId: string,
  opts: {
    sinceMinutes?: number;
    limit?: number;
    container?: string;
  } = {},
): Promise<AppLogsResult> {
  const params = new URLSearchParams();
  params.set('since', String(opts.sinceMinutes ?? 60));
  params.set('limit', String(opts.limit ?? 60));
  if (opts.container) params.set('container', opts.container);
  try {
    return await browserApi.get<AppLogsResult>(
      `/projects/${projectId}/observability/logs?${params.toString()}`,
    );
  } catch {
    return {
      containers: [],
      lines: [],
      sinceMinutes: opts.sinceMinutes ?? 60,
    };
  }
}
