import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { execFileSync } from 'child_process';
import { PrismaService } from '@/prisma/prisma.service';

/**
 * What a project's app has been doing, read from the machine's own records.
 *
 * Two sources, both already on the platform:
 *
 * - **Requests**: the edge's (Traefik's) JSON access log, held in Loki as
 *   the stream `container=fidscript_traefik`. Every request that reached
 *   the app is one line in it — the method, the path, the host, the
 *   status it came back with, and how long it took. Nothing extra is
 *   instrumented; the log the edge already writes is the record.
 *
 * - **App logs**: every container the project runs writes to stdout, and
 *   the log collector (promtail) captures stdout from every container on
 *   the machine into Loki. A project's containers are named after the
 *   project, so its stream is the `container` label with the project's
 *   prefix.
 *
 * What a project answers on — its platform host and its bound domains —
 * comes from the database, so the right streams are asked, not the
 * machine's whole log.
 */

/** One request the edge answered. */
export interface RequestEvent {
  at: string;
  method: string;
  path: string;
  host: string;
  status: number;
  /** How long the app took to answer, in milliseconds. */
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
  /** By status class, the way a person reads it: 2xx, 3xx, 4xx, 5xx, other. */
  byStatus: Record<string, number>;
  /** By the method it came with. */
  byMethod: Record<string, number>;
  /** How long it took to answer, across the sample: the mean, and 95% of
      requests came back faster than this. */
  avgMs: number;
  p95Ms: number;
  /** The routes the traffic took, most-trafficked first. */
  topRoutes: RequestRouteStat[];
  /** The failures themselves, newest first — what debugging starts from. */
  recentFailures: RequestEvent[];
  /** The hosts it was read from — empty when the project has no host yet. */
  hosts: string[];
}

export interface AppLogLine {
  at: string;
  container: string;
  line: string;
}

@Injectable()
export class ObservabilityService {
  private readonly logger = new Logger(ObservabilityService.name);

  constructor(
    private prisma: PrismaService,
    private config: ConfigService,
  ) {}

  private lokiBase(): string {
    return (
      this.config.get<string>('LOKI_INTERNAL_URL') ?? 'http://fidscript_loki:3100'
    );
  }

  /**
   * The hosts the project answers on: its platform host (the subdomain)
   * plus every domain bound to it.
   */
  private async projectHosts(projectId: string): Promise<string[]> {
    const [project, domains] = await Promise.all([
      this.prisma.project.findUnique({ where: { id: projectId }, select: { subdomain: true } }),
      this.prisma.domain.findMany({ where: { projectId }, select: { domain: true } }),
    ]);
    const platformDomain = this.config.get<string>('PLATFORM_DOMAIN', 'fidscript.com');
    const hosts = new Set<string>();
    if (project?.subdomain) hosts.add(`${project.subdomain}.${platformDomain}`);
    for (const d of domains) hosts.add(d.domain);
    return [...hosts];
  }

  /**
   * The project's containers, by name — what it is running right now.
   *
   * The deployment engine names a project's containers after the project
   * (`fidscript-{slug}-{id8}`), so the prefix finds them all: the app and
   * anything it runs beside it.
   */
  async appContainers(projectId: string): Promise<string[]> {
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      select: { slug: true },
    });
    if (!project?.slug) return [];
    try {
      const names = execFileSync(
        'docker',
        ['ps', '-a', '--filter', 'label=fidscript.deployment=true', '--format', '{{.Names}}'],
        { timeout: 10_000, stdio: 'pipe' },
      )
        .toString()
        .split('\n')
        .filter(Boolean);
      const prefix = `fidscript-${project.slug}-`;
      return names.filter((n) => n.startsWith(prefix));
    } catch (err) {
      this.logger.warn(
        `Could not list the project's containers: ${err instanceof Error ? err.message : String(err)}`,
      );
      return [];
    }
  }

  /**
   * What the project's app was asked, over a window: how much traffic,
   * in which shape (method, route), which came back successful and which
   * failed, and the failures themselves, newest first.
   */
  async requestsOverview(
    projectId: string,
    sinceMinutes = 60,
  ): Promise<RequestsOverview> {
    const hosts = await this.projectHosts(projectId);
    if (hosts.length === 0) {
      return {
        sinceMinutes,
        total: 0,
        byStatus: {},
        byMethod: {},
        avgMs: 0,
        p95Ms: 0,
        topRoutes: [],
        recentFailures: [],
        hosts: [],
      };
    }

    // The edge's access log, one line per request, filtered to the hosts.
    // A `|~` line filter on the host keeps only the project's lines. The
    // filter is a regex, and the log store rejects `\.` escapes in it —
    // so a dot is written as `.*`: a dot in a host name matches itself,
    // and nothing that is not one.
    const now = Date.now();
    const start = now - sinceMinutes * 60 * 1000;
    const events: RequestEvent[] = [];
    const filter = hosts.map((h) => h.replace(/\./g, '.*')).join('|');
    // The log store caps a single read at 5 000 lines (its max_entries_limit).
    // A busy project in a 24-hour window carries more than that — the read
    // then covers the newest 5 000 requests, which is the window a debug
    // starts from anyway.
    try {
      events.push(...(await this.lokiRange(
        `{container="fidscript_traefik"} |~ "${filter}"`,
        start,
        now + 60_000, // a little slack forward: log timestamps drift
        5_000,
      )));
    } catch (err) {
      this.logger.warn(
        `Could not read the edge's request log: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    return this.summarize(events, hosts, sinceMinutes);
  }

  /**
   * The individual requests, newest first — the raw record, not the
   * summary. A status floor pulls the failures; a method pulls one
   * method's traffic.
   */
  async requestEvents(
    projectId: string,
    opts: { sinceMinutes?: number; limit?: number; minStatus?: number; method?: string } = {},
  ): Promise<{ hosts: string[]; events: RequestEvent[]; sinceMinutes: number }> {
    const sinceMinutes = opts.sinceMinutes ?? 60;
    const limit = Math.min(opts.limit ?? 50, 200);
    const hosts = await this.projectHosts(projectId);
    if (hosts.length === 0) return { hosts: [], events: [], sinceMinutes };

    const now = Date.now();
    const start = now - sinceMinutes * 60 * 1000;
    // The log store rejects `\.` escapes in its filters — a dot is written
    // as `.*`: it matches itself, and nothing that is not one.
    const filter = hosts.map((h) => h.replace(/\./g, '.*')).join('|');

    let events: RequestEvent[] = [];
    try {
      events = await this.lokiRange(
        `{container="fidscript_traefik"} |~ "${filter}"`,
        start,
        now + 60_000,
        Math.max(limit * 4, 100),
      );
    } catch (err) {
      this.logger.warn(
        `Could not read the edge's request log: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    const minStatus = opts.minStatus ?? 0;
    const method = opts.method?.toUpperCase();
    const filtered = events
      .filter((e) => e.status >= minStatus && (!method || e.method === method))
      .sort((a, b) => b.at.localeCompare(a.at))
      .slice(0, limit);

    return { hosts, events: filtered, sinceMinutes };
  }

  /**
   * What the project's own containers have said — the app's logs, newest
   * first, one line at a time with the container it came from. A container
   * name reads only that stream; without one, every container the
   * project runs is read.
   */
  async appLogs(
    projectId: string,
    opts: { sinceMinutes?: number; limit?: number; container?: string } = {},
  ): Promise<{ containers: string[]; lines: AppLogLine[]; sinceMinutes: number }> {
    const sinceMinutes = opts.sinceMinutes ?? 60;
    const limit = Math.min(opts.limit ?? 60, 200);
    const containers = await this.appContainers(projectId);

    // A named container is read only when it is one of the project's —
    // the name is part of the stream's identity.
    const named = opts.container?.trim();
    const targets = named
      ? containers.includes(named)
        ? [named]
        : []
      : containers;

    const lines: AppLogLine[] = [];
    const now = Date.now();
    const start = now - sinceMinutes * 60 * 1000;
    for (const name of targets) {
      try {
        const got = await this.lokiRange(
          `{container="${name.replace(/"/g, '')}"}`,
          start,
          now + 60_000,
          limit,
        );
        for (const event of got) lines.push({ at: event.at, container: name, line: event.line });
      } catch (err) {
        this.logger.warn(
          `Could not read ${name}'s log: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    lines.sort((a, b) => b.at.localeCompare(a.at));
    return { containers, lines: lines.slice(0, limit), sinceMinutes };
  }

  // — internals —

  private summarize(
    events: RequestEvent[],
    hosts: string[],
    sinceMinutes: number,
  ): RequestsOverview {
    const byStatus: Record<string, number> = {};
    const byMethod: Record<string, number> = {};
    const routes = new Map<string, RequestRouteStat & { durations: number[] }>();
    const failures: RequestEvent[] = [];

    const bucket = (status: number) => {
      if (status >= 500) return '5xx';
      if (status >= 400) return '4xx';
      if (status >= 300) return '3xx';
      if (status >= 200) return '2xx';
      return 'other';
    };

    for (const e of events) {
      byStatus[bucket(e.status)] = (byStatus[bucket(e.status)] ?? 0) + 1;
      if (e.method) byMethod[e.method] = (byMethod[e.method] ?? 0) + 1;
      const key = `${e.method} ${e.path}`;
      const r = routes.get(key) ?? {
        method: e.method,
        path: e.path,
        count: 0,
        errors: 0,
        avgMs: 0,
        durations: [],
      };
      r.count += 1;
      r.durations.push(e.durationMs);
      if (e.status >= 400) r.errors += 1;
      routes.set(key, r);
      if (e.status >= 400) failures.push(e);
    }

    const durations = events.map((e) => e.durationMs).sort((a, b) => a - b);
    const avgMs =
      durations.length > 0
        ? Math.round(durations.reduce((s, v) => s + v, 0) / durations.length)
        : 0;
    const p95Ms =
      durations.length > 0 ? Math.round(durations[Math.floor(durations.length * 0.95)] ?? 0) : 0;

    const topRoutes = [...routes.values()]
      .map((r) => ({
        method: r.method,
        path: r.path,
        count: r.count,
        errors: r.errors,
        avgMs:
          r.durations.length > 0
            ? Math.round(r.durations.reduce((s, v) => s + v, 0) / r.durations.length)
            : 0,
      }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 15);

    failures.sort((a, b) => b.at.localeCompare(a.at));

    return {
      sinceMinutes,
      total: events.length,
      byStatus,
      byMethod,
      avgMs,
      p95Ms,
      topRoutes,
      recentFailures: failures.slice(0, 50),
      hosts,
    };
  }

  /**
   * A range read of one stream from Loki. The answer is the stream's lines
   * parsed into events: the access-log lines into request events, the app's
   * stdout lines into their raw text.
   */
  /**
   * A range read of one stream from Loki. The answer is the stream's lines
   * as records: an access-log line is parsed into its fields (method,
   * path, status, duration), a plain stdout line keeps its raw text.
   */
  private async lokiRange(
    query: string,
    startMs: number,
    endMs: number,
    limit: number,
  ): Promise<
    Array<{
      at: string;
      line: string;
      status: number;
      method: string;
      path: string;
      host: string;
      durationMs: number;
    }>
  > {
    const base = this.lokiBase();
    const start = startMs * 1_000_000;
    const end = endMs * 1_000_000;
    const response = await fetch(
      `${base}/loki/api/v1/query_range?query=${encodeURIComponent(query)}&start=${start}&end=${end}&limit=${limit}&direction=backward`,
      { signal: AbortSignal.timeout(15_000) },
    );
    if (!response.ok) {
      throw new Error(`Loki answered ${response.status} for the request log`);
    }
    const body = (await response.json()) as {
      data?: {
        result?: Array<{
          stream?: Record<string, string>;
          values?: Array<[string, string]>;
        }>;
      };
    };

    return (body.data?.result ?? []).flatMap((entry) =>
      (entry.values ?? []).map(([tsNano, raw]) => {
        // The collector stores each line in a `log` field; the access log's
        // own JSON is the value of that field.
        let text = raw;
        try {
          const wrapped = JSON.parse(raw) as { log?: string };
          if (wrapped.log !== undefined) text = wrapped.log;
        } catch {
          /* the line is already the raw text */
        }
        // The access log is JSON one per line; the app's stdout is text.
        try {
          const parsed = JSON.parse(text) as {
            Time?: string;
            RequestMethod?: string;
            RequestPath?: string;
            RequestHost?: string;
            DownstreamStatus?: number;
            Duration?: number; // nanoseconds, as the edge writes it
          };
          if (parsed.RequestMethod || parsed.RequestHost) {
            return {
              at: parsed.Time ?? new Date(Number(tsNano) / 1e6).toISOString(),
              line: `${parsed.RequestMethod} ${parsed.RequestPath} → ${parsed.DownstreamStatus}`,
              status: parsed.DownstreamStatus ?? 0,
              method: parsed.RequestMethod ?? '',
              path: parsed.RequestPath ?? '',
              host: parsed.RequestHost ?? '',
              durationMs: parsed.Duration != null ? Math.round(parsed.Duration / 1e6) : 0,
            };
          }
        } catch {
          /* not JSON — a plain log line */
        }
        return {
          at: new Date(Number(tsNano) / 1e6).toISOString(),
          line: text,
          status: 0,
          method: '',
          path: '',
          host: '',
          durationMs: 0,
        };
      }),
    );
  }
}
