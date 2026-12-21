'use client';

import * as React from 'react';

import {
  getRequestEvents,
  getRequestsOverview,
  getProjectAppLogs,
  type RequestsOverview,
  type RequestEvent,
} from '@/lib/api/observability';

/**
 * The deployments page's Traffic & Logs tab — the project's record of
 * itself, read from the machine: what its app was asked (method, route,
 * status, speed), the failures themselves, and what the app's own
 * containers said.
 *
 * Everything is a fresh read of the log store — nothing here is the
 * console's memory of the machine.
 */
export function ProjectObservabilityPanel({
  projectId,
}: {
  projectId: string;
}) {
  const [windowMin, setWindowMin] = React.useState(60);
  const [overview, setOverview] = React.useState<RequestsOverview | null>(null);
  const [failures, setFailures] = React.useState<RequestEvent[]>([]);
  const [logText, setLogText] = React.useState<string[]>([]);
  const [logContainers, setLogContainers] = React.useState<string[]>([]);
  const [logsBusy, setLogsBusy] = React.useState(false);

  // The summary and the failures, on mount and on a window change.
  React.useEffect(() => {
    let cancelled = false;
    const load = async () => {
      const [o, events] = await Promise.all([
        getRequestsOverview(projectId, windowMin),
        getRequestEvents(projectId, {
          sinceMinutes: windowMin,
          limit: 50,
          minStatus: 400,
        }),
      ]);
      if (cancelled) return;
      setOverview(o);
      setFailures(events.events);
    };
    void load();
    const poll = setInterval(() => void load(), 30_000);
    return () => {
      cancelled = true;
      clearInterval(poll);
    };
  }, [projectId, windowMin]);

  const readLogs = async () => {
    setLogsBusy(true);
    const res = await getProjectAppLogs(projectId, {
      sinceMinutes: windowMin,
      limit: 100,
    });
    setLogContainers(res.containers);
    setLogText(
      res.lines.map((l) => `${l.at}  ${l.container}  ${l.line}`),
    );
    setLogsBusy(false);
  };

  const statusColor = (status: number) =>
    status >= 500
      ? 'text-rose-600 dark:text-rose-400'
      : status >= 400
        ? 'text-amber-600 dark:text-amber-400'
        : 'text-emerald-600 dark:text-emerald-400';

  return (
    <div className="space-y-4">
      {/* The window the reads cover. */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          What the app was asked, and what it said — read from the machine&rsquo;s
          own records. The edge logs every request it answers; the app&rsquo;s
          containers log everything they write.
        </p>
        <div className="flex items-center gap-1 rounded-lg border border-zinc-200 bg-zinc-100 p-0.5 dark:border-zinc-800 dark:bg-zinc-900">
          {[15, 60, 240, 1440].map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setWindowMin(m)}
              className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                windowMin === m
                  ? 'bg-white text-zinc-900 shadow-xs dark:bg-zinc-800 dark:text-zinc-100'
                  : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
              }`}
            >
              {m <= 60 ? `${m}m` : m === 240 ? '4h' : '24h'}
            </button>
          ))}
        </div>
      </div>

      {/* The summary */}
      {overview ? (
        <section className="rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800/80 dark:bg-zinc-900/40">
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-xs">
            <span className="text-zinc-700 dark:text-zinc-300">
              <span className="font-mono text-base font-semibold text-zinc-900 dark:text-zinc-100">
                {overview.total}
              </span>{' '}
              requests in {overview.sinceMinutes}m
            </span>
            <span className="font-mono tabular-nums text-zinc-500 dark:text-zinc-400">
              2xx {overview.byStatus['2xx'] ?? 0} · 3xx {overview.byStatus['3xx'] ?? 0} · 4xx {overview.byStatus['4xx'] ?? 0} · 5xx {overview.byStatus['5xx'] ?? 0}
            </span>
            <span className="font-mono tabular-nums text-zinc-500 dark:text-zinc-400">
              avg {overview.avgMs}ms · p95 {overview.p95Ms}ms
            </span>
            {overview.hosts.length > 0 ? (
              <span className="font-mono text-zinc-500 dark:text-zinc-400">
                {overview.hosts.join(', ')}
              </span>
            ) : null}
          </div>

          {Object.keys(overview.byMethod).length > 0 ? (
            <div className="mt-3 flex flex-wrap gap-2">
              {Object.entries(overview.byMethod).map(([m, n]) => (
                <span
                  key={m}
                  className="rounded-md border border-zinc-200 bg-zinc-50 px-2 py-0.5 font-mono text-[11px] text-zinc-600 dark:border-zinc-700 dark:bg-zinc-800/60 dark:text-zinc-300"
                >
                  {m} {n}
                </span>
              ))}
            </div>
          ) : null}

          {overview.topRoutes.length > 0 ? (
            <table className="mt-4 w-full text-left text-xs">
              <thead>
                <tr className="border-b border-zinc-200 text-zinc-500 dark:border-zinc-800">
                  <th className="py-1.5 pr-3 font-medium">Route</th>
                  <th className="py-1.5 pr-3 font-medium">Method</th>
                  <th className="py-1.5 pr-3 text-right font-medium">Requests</th>
                  <th className="py-1.5 pr-3 text-right font-medium">Failed</th>
                  <th className="py-1.5 text-right font-medium">Avg</th>
                </tr>
              </thead>
              <tbody>
                {overview.topRoutes.map((r) => (
                  <tr
                    key={`${r.method}-${r.path}`}
                    className="border-b border-zinc-100 last:border-0 dark:border-zinc-800/60"
                  >
                    <td className="max-w-md truncate py-1.5 pr-3 font-mono text-zinc-700 dark:text-zinc-300">
                      {r.path}
                    </td>
                    <td className="py-1.5 pr-3 font-mono text-zinc-500 dark:text-zinc-400">
                      {r.method}
                    </td>
                    <td className="py-1.5 pr-3 text-right font-mono tabular-nums text-zinc-700 dark:text-zinc-300">
                      {r.count}
                    </td>
                    <td className={`py-1.5 pr-3 text-right font-mono tabular-nums ${r.errors > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-zinc-500 dark:text-zinc-400'}`}>
                      {r.errors}
                    </td>
                    <td className="py-1.5 text-right font-mono tabular-nums text-zinc-500 dark:text-zinc-400">
                      {r.avgMs}ms
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}
        </section>
      ) : null}

      {/* The failures themselves */}
      <section className="rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800/80 dark:bg-zinc-900/40">
        <h3 className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
          Failed requests
        </h3>
        <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
          What the app answered with an error, newest first — where a debug
          starts.
        </p>
        {failures.length === 0 ? (
          <p className="mt-3 text-xs text-zinc-400">
            Nothing failed in the window.
          </p>
        ) : (
          <div className="mt-3 max-h-72 overflow-y-auto">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-white dark:bg-zinc-900">
                <tr className="border-b border-zinc-200 text-[11px] text-zinc-500 dark:border-zinc-800">
                  <th className="py-1.5 pr-3 font-medium">Time</th>
                  <th className="py-1.5 pr-3 font-medium">Method</th>
                  <th className="py-1.5 pr-3 font-medium">Status</th>
                  <th className="py-1.5 pr-3 font-medium">Path</th>
                  <th className="py-1.5 pr-3 text-right font-medium">Time</th>
                  <th className="py-1.5 font-medium">Host</th>
                </tr>
              </thead>
              <tbody>
                {failures.map((e, i) => (
                  <tr
                    key={`${e.at}-${i}`}
                    className="border-b border-zinc-100 last:border-0 dark:border-zinc-800/60"
                  >
                    <td className="py-1.5 pr-3 font-mono text-zinc-500 dark:text-zinc-400">
                      {new Date(e.at).toLocaleTimeString()}
                    </td>
                    <td className="py-1.5 pr-3 font-mono text-zinc-700 dark:text-zinc-300">
                      {e.method}
                    </td>
                    <td className={`py-1.5 pr-3 font-mono font-semibold ${statusColor(e.status)}`}>
                      {e.status}
                    </td>
                    <td className="max-w-md truncate py-1.5 pr-3 font-mono text-zinc-700 dark:text-zinc-300" title={e.path}>
                      {e.path}
                    </td>
                    <td className="py-1.5 pr-3 text-right font-mono tabular-nums text-zinc-500 dark:text-zinc-400">
                      {Math.round(e.durationMs)}ms
                    </td>
                    <td className="py-1.5 font-mono text-zinc-500 dark:text-zinc-400">
                      {e.host}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* What the app's own containers said */}
      <section className="rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800/80 dark:bg-zinc-900/40">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
              The app&rsquo;s logs
            </h3>
            <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
              Every container the project runs, what it has said — the
              record a debugger reads beside the failed requests.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void readLogs()}
            disabled={logsBusy}
            className="rounded-md border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-700 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-300"
          >
            {logsBusy ? 'Reading…' : 'Read the logs'}
          </button>
        </div>

        {logText.length === 0 && !logsBusy ? (
          <p className="mt-3 text-xs text-zinc-400">
            Nothing read yet. &ldquo;Read the logs&rdquo; pulls the last lines the
            project&rsquo;s containers have said.
          </p>
        ) : null}
        {logText.length > 0 ? (
          <div className="mt-3">
            {logContainers.length > 0 ? (
              <p className="mb-2 text-[11px] font-mono text-zinc-400">
                {logContainers.join(', ')}
              </p>
            ) : null}
            <div className="max-h-80 overflow-y-auto rounded-md bg-zinc-950 px-4 py-3">
              <pre className="whitespace-pre-wrap font-mono text-[11px] leading-relaxed text-zinc-300">
                {logText.join('\n')}
              </pre>
            </div>
          </div>
        ) : null}
      </section>
    </div>
  );
}
