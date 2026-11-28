'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { Search } from 'lucide-react';

import {
  DeploymentSlideOver,
  STATUS_LABEL,
  toDeployStatus,
} from '@/components/deployment/deployment-slide-over';
import { StatusLabel, ScrollArea } from '@/components/design/ui';
import type { DeployStatus } from '@/lib/design/types';
import type { Deployment } from '@/lib/api/resources';
import { sayWhen } from '@/lib/events';

/** The platform's status word, said the way the history table says it. */
function rowStatus(status: string): { status: DeployStatus; label?: string } {
  const mapped = toDeployStatus(status);
  if (status.toUpperCase() === 'STOPPED') {
    return { status: mapped, label: 'Stopped' };
  }
  return { status: mapped, label: STATUS_LABEL[mapped] };
}

/** How long it took, when it has finished at all. */
function durationOf(deployment: Deployment): string {
  if (!deployment.completedAt) return '—';
  const seconds = Math.round(
    (new Date(deployment.completedAt).getTime() -
      new Date(deployment.createdAt).getTime()) /
      1000,
  );
  if (seconds <= 0) return '—';
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

/**
 * The short reason a failed row that never passed its environment check
 * carries: "environment not ready (N)". The full list is in the slide-over
 * and the detail page — the row only names that it was the gate, so a
 * person scanning the table knows which failures are a config miss and
 * which are a build miss.
 */
function envReason(deployment: Deployment): string | null {
  const report = deployment.envValidation;
  if (!report || report.ok) return null;
  const count = report.errors.length;
  return `Environment not ready${count ? ` (${count})` : ''}`;
}

/**
 * The deployment history, as a table the design draws.
 *
 * The search and the filters are the screen's own; the rows are the
 * platform's deployments, newest first. A press opens the inspector
 * slide-over, which reads the build log from where the platform keeps it.
 */
export function DeploymentHistoryTable({
  deployments,
  projectName,
  projectSlug,
  currentId,
}: {
  deployments: Deployment[];
  projectName: string;
  projectSlug: string;
  /** The deployment that answers for the project, when one does. */
  currentId: string | null;
}) {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | DeployStatus>('all');
  const [branchFilter, setBranchFilter] = useState('all');
  const [selected, setSelected] = useState<Deployment | null>(null);

  const branches = useMemo(() => {
    const seen = new Set<string>();
    for (const deployment of deployments) {
      const branch = deployment.release?.branch;
      if (branch) seen.add(branch);
    }
    return [...seen];
  }, [deployments]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return deployments.filter((deployment) => {
      if (
        statusFilter !== 'all' &&
        toDeployStatus(deployment.status) !== statusFilter
      ) {
        return false;
      }
      const branch = deployment.release?.branch ?? '';
      if (branchFilter !== 'all' && branch !== branchFilter) return false;
      if (
        q &&
        !(deployment.release?.commitSha ?? '').toLowerCase().includes(q) &&
        !branch.toLowerCase().includes(q) &&
        !(deployment.release?.version ?? '').toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [deployments, search, statusFilter, branchFilter]);

  const selectClass =
    'rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 text-xs dark:border-zinc-800 dark:bg-zinc-900';

  return (
    <section className="overflow-hidden rounded-lg border border-zinc-200 bg-white dark:border-zinc-800/80 dark:bg-zinc-900/40">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-zinc-200 px-6 py-4 dark:border-zinc-800/80">
        <div className="relative w-full sm:w-72">
          <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
          <input
            type="text"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search by commit, branch, or version…"
            className="w-full pl-8 pr-3 py-1.5 text-xs rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-orange-500/40"
          />
        </div>

        <div className="flex items-center gap-2">
          <select
            value={statusFilter}
            onChange={(event) =>
              setStatusFilter(event.target.value as 'all' | DeployStatus)
            }
            className={selectClass}
          >
            <option value="all">All statuses</option>
            <option value="success">Ready</option>
            <option value="building">Building</option>
            <option value="queued">Queued</option>
            <option value="failed">Failed</option>
            <option value="blocked">Blocked</option>
          </select>

          <select
            value={branchFilter}
            onChange={(event) => setBranchFilter(event.target.value)}
            className={selectClass}
          >
            <option value="all">All branches</option>
            {branches.map((branch) => (
              <option key={branch} value={branch}>
                {branch}
              </option>
            ))}
          </select>
        </div>
      </div>

      <ScrollArea className="max-h-[380px]">
        {filtered.length === 0 ? (
          <div className="p-8 text-center text-xs text-zinc-500 dark:text-zinc-400">
            {deployments.length === 0 ? (
              <>
                Nothing is up yet.{' '}
                <Link
                  href={`/projects/${projectSlug}/deployments/new`}
                  className="text-orange-600 hover:underline dark:text-orange-400"
                >
                  Deploy the first version
                </Link>
                .
              </>
            ) : (
              'No deployments match this filter.'
            )}
          </div>
        ) : (
          <table className="w-full border-collapse text-left">
            <thead className="sticky top-0 z-10 bg-white dark:bg-zinc-950/95 backdrop-blur-xs">
              <tr className="border-b border-zinc-200 text-[11px] font-medium text-zinc-500 dark:border-zinc-800/80 dark:text-zinc-400">
                <th className="px-6 py-2.5">Deployment</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5">Source</th>
                <th className="px-4 py-2.5 text-right">Duration</th>
                <th className="px-6 py-2.5 text-right">Age</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-200 text-xs dark:divide-zinc-800/80">
              {filtered.map((deployment) => {
                const { status, label } = rowStatus(deployment.status);
                const isCurrent = deployment.id === currentId;
                return (
                  <tr
                    key={deployment.id}
                    onClick={() => setSelected(deployment)}
                    className="h-12 cursor-pointer transition-colors hover:bg-zinc-50 dark:hover:bg-zinc-900/70"
                  >
                    <td className="px-6">
                      <div className="flex items-center gap-2 font-medium text-zinc-900 dark:text-zinc-100">
                        <span>
                          {deployment.release?.version ?? 'A deployment'} ·{' '}
                          {new Date(deployment.createdAt).toLocaleDateString(
                            'en-US',
                            { month: 'short', day: 'numeric' },
                          )}
                        </span>
                        {isCurrent ? (
                          <span className="text-[11px] font-normal text-orange-600 dark:text-orange-400">
                            · Current
                          </span>
                        ) : null}
                      </div>
                      <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                        branch {deployment.release?.branch ?? '—'}
                      </div>
                    </td>
                    <td className="px-4">
                      <StatusLabel status={status} labelOverride={label} />
                      {envReason(deployment) ? (
                        <div className="mt-0.5 text-[11px] text-rose-600 dark:text-rose-400">
                          {envReason(deployment)}
                        </div>
                      ) : null}
                    </td>
                    <td className="px-4 font-mono text-zinc-600 dark:text-zinc-300">
                      {deployment.release?.commitSha
                        ? deployment.release.commitSha.slice(0, 8)
                        : '—'}{' '}
                      · {deployment.release?.branch ?? '—'}
                    </td>
                    <td className="px-4 text-right font-mono tabular-nums text-zinc-500 dark:text-zinc-400">
                      {durationOf(deployment)}
                    </td>
                    <td className="px-6 text-right font-mono tabular-nums text-zinc-500 dark:text-zinc-400">
                      {sayWhen(deployment.createdAt)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </ScrollArea>

      {selected ? (
        <DeploymentSlideOver
          deployment={selected}
          projectName={projectName}
          projectSlug={projectSlug}
          onClose={() => setSelected(null)}
        />
      ) : null}
    </section>
  );
}
