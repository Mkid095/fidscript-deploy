'use client';

import { useEffect, useRef, useState } from 'react';
import { getRequestsOverview, type RequestsOverview } from '@/lib/api/observability';

/**
 * The app's traffic, live.
 *
 * This is the number the container chart can only hint at: what the app
 * itself answered. The read is the machine's own request record over the
 * last hour — what was asked, what came back, how long it took — and it
 * is asked again every ten seconds while the screen is open, so a failure
 * that starts now is on the screen before the person has to refresh it.
 */

const REFRESH_MS = 10_000;

function formatMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '—';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(2)}s`;
}

function percent(part: number, whole: number): string {
  if (whole <= 0) return '0%';
  return `${((part / whole) * 100).toFixed(part / whole < 0.01 ? 2 : 1)}%`;
}

export function AppRequestsPanel({ projectId }: { projectId: string }) {
  const [overview, setOverview] = useState<RequestsOverview | null>(null);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(null);

  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      const res = await getRequestsOverview(projectId, 60);
      if (cancelled) return;
      if (res) {
        setOverview(res);
        setUpdatedAt(Date.now());
        setFailed(false);
      } else {
        setFailed(true);
      }
      timer.current = setTimeout(load, REFRESH_MS);
    };

    load();
    return () => {
      cancelled = true;
      if (timer.current) clearTimeout(timer.current);
    };
  }, [projectId]);

  const total = overview?.total ?? 0;
  const byStatus = overview?.byStatus ?? {};
  const errors =
    (byStatus['5xx'] ?? 0) + (byStatus['4xx'] ?? 0);
  const p95 = overview?.p95Ms ?? 0;
  const avg = overview?.avgMs ?? 0;
  const routes = overview?.topRoutes ?? [];
  const failures = overview?.recentFailures ?? [];

  const busy = !overview && !failed;

  return (
    <section className="rounded-lg border border-zinc-200 bg-white dark:border-zinc-800/80 dark:bg-zinc-900/40 p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            The app’s traffic
          </h2>
          <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
            What the deployment answered in the last hour — its own record,
            read from the machine.
          </p>
        </div>
        <div className="flex items-center gap-1.5 text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums">
          <span
            className={`inline-block size-1.5 rounded-full ${
              failed
                ? 'bg-rose-500'
                : overview
                  ? 'bg-emerald-500'
                  : 'animate-pulse bg-zinc-400'
            }`}
          />
          {updatedAt
            ? `updated ${new Date(updatedAt).toLocaleTimeString()}`
            : failed
              ? 'the record did not answer'
              : 'reading…'}
        </div>
      </div>

      {busy ? (
        <div className="flex items-center justify-center py-10 text-xs text-zinc-500">
          Reading the request record…
        </div>
      ) : failed ? (
        <div className="rounded-md border border-rose-500/30 bg-rose-500/5 px-4 py-3 text-xs text-rose-600 dark:text-rose-400">
          The request record could not be read. If the observability add-on
          is installed, check that the log store is up — otherwise this
          panel has no record to read.
        </div>
      ) : total === 0 ? (
        <div className="rounded-md border border-zinc-200 dark:border-zinc-800/80 px-4 py-3 text-xs text-zinc-500 dark:text-zinc-400">
          No requests have been recorded for this deployment in the last
          hour. A site that has not been visited has nothing to measure.
        </div>
      ) : (
        <>
          {/* The headline numbers */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-md border border-zinc-200 dark:border-zinc-800/80 px-3 py-2.5">
              <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                Requests
              </div>
              <div className="mt-0.5 text-lg font-semibold font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
                {total}
              </div>
            </div>
            <div className="rounded-md border border-zinc-200 dark:border-zinc-800/80 px-3 py-2.5">
              <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                Error rate
              </div>
              <div
                className={`mt-0.5 text-lg font-semibold font-mono tabular-nums ${
                  errors > 0
                    ? 'text-rose-600 dark:text-rose-400'
                    : 'text-emerald-600 dark:text-emerald-400'
                }`}
              >
                {percent(errors, total)}
                <span className="ml-1.5 text-xs font-normal text-zinc-500">
                  {errors}
                </span>
              </div>
            </div>
            <div className="rounded-md border border-zinc-200 dark:border-zinc-800/80 px-3 py-2.5">
              <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                p95 response
              </div>
              <div className="mt-0.5 text-lg font-semibold font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
                {formatMs(p95)}
              </div>
            </div>
            <div className="rounded-md border border-zinc-200 dark:border-zinc-800/80 px-3 py-2.5">
              <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                Average
              </div>
              <div className="mt-0.5 text-lg font-semibold font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
                {formatMs(avg)}
              </div>
            </div>
          </div>

          {/* Where the traffic went */}
          <div>
            <div className="mb-1.5 text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
              The busiest routes
            </div>
            <div className="overflow-x-auto rounded-md border border-zinc-200 dark:border-zinc-800/80">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-zinc-200 dark:border-zinc-800/80 text-[11px] text-zinc-500">
                  <tr>
                    <th className="px-3 py-2 font-medium">Method</th>
                    <th className="px-3 py-2 font-medium">Route</th>
                    <th className="px-3 py-2 text-right font-medium">Requests</th>
                    <th className="px-3 py-2 text-right font-medium">Errors</th>
                    <th className="px-3 py-2 text-right font-medium">Avg</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-200/70 dark:divide-zinc-800/60">
                  {routes.slice(0, 8).map((route, i) => (
                    <tr key={`${route.method}:${route.path}:${i}`}>
                      <td className="px-3 py-2 font-mono text-[11px] text-zinc-500">
                        {route.method}
                      </td>
                      <td className="max-w-64 truncate px-3 py-2 font-mono text-zinc-700 dark:text-zinc-300">
                        {route.path}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums text-zinc-700 dark:text-zinc-300">
                        {route.count}
                      </td>
                      <td
                        className={`px-3 py-2 text-right font-mono tabular-nums ${
                          route.errors > 0
                            ? 'text-rose-600 dark:text-rose-400'
                            : 'text-zinc-500'
                        }`}
                      >
                        {route.errors}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums text-zinc-500">
                        {formatMs(route.avgMs)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* What failed */}
          {failures.length > 0 ? (
            <div>
              <div className="mb-1.5 text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                The most recent failures
              </div>
              <div className="divide-y divide-zinc-200/70 dark:divide-zinc-800/60 rounded-md border border-zinc-200 dark:border-zinc-800/80">
                {failures.slice(0, 5).map((event, i) => (
                  <div key={i} className="flex items-center gap-3 px-3 py-2 text-xs">
                    <span className="font-mono text-[11px] tabular-nums text-zinc-500">
                      {new Date(event.at).toLocaleTimeString()}
                    </span>
                    <span className="font-mono text-[11px] text-zinc-500">
                      {event.method}
                    </span>
                    <span className="min-w-0 flex-1 truncate font-mono text-zinc-700 dark:text-zinc-300">
                      {event.path}
                    </span>
                    <span className="font-mono text-[11px] font-semibold text-rose-600 dark:text-rose-400 tabular-nums">
                      {event.status}
                    </span>
                    <span className="font-mono text-[11px] tabular-nums text-zinc-500">
                      {formatMs(event.durationMs)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
