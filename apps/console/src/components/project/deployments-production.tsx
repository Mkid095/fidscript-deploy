'use client';

import { toDeployStatus } from '@/components/deployment/deployment-slide-over';
import { BuildHistoryBarStrip } from '@/components/design/charts';
import type { BuildBar } from '@/lib/design/types';
import type { Deployment } from '@/lib/api/resources';

/** The last twelve builds, oldest first — what the strip reads. */
function toBars(deployments: Deployment[]): BuildBar[] {
  const recent = deployments.slice(0, 12).reverse();
  return recent.map((deployment) => {
    const status = toDeployStatus(deployment.status);
    const barStatus: BuildBar['status'] =
      status === 'queued' ? 'building' : status;
    let duration = '—';
    if (deployment.completedAt) {
      const seconds = Math.round(
        (new Date(deployment.completedAt).getTime() -
          new Date(deployment.createdAt).getTime()) /
          1000,
      );
      if (seconds > 0) duration = `${seconds}s`;
    }
    return {
      id: deployment.id,
      commit: deployment.release?.commitSha?.slice(0, 8) ?? '—',
      status: barStatus,
      duration,
    };
  });
}

/**
 * What is live right now, and how the recent builds look.
 *
 * The state is the platform's own read — the newest successful deployment
 * that has an address — and the strip is the last twelve builds, not a
 * forecast.
 */
export function ProductionCard({
  deployments,
  live,
  liveState,
  liveUrl,
}: {
  deployments: Deployment[];
  live: Deployment | null;
  liveState: 'live' | 'building' | 'none';
  liveUrl: string | null;
}) {
  const bars = toBars(deployments);

  const stateWord =
    liveState === 'live' ? 'Live' : liveState === 'building' ? 'Building' : 'None';
  const stateClass =
    liveState === 'live'
      ? 'text-emerald-600 dark:text-emerald-400'
      : liveState === 'building'
        ? 'text-orange-600 dark:text-orange-400'
        : 'text-zinc-400 dark:text-zinc-500';

  return (
    <section className="flex flex-wrap items-center justify-between gap-6 rounded-lg border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-zinc-900/40">
      <div className="space-y-1">
        <div className="flex items-center gap-2.5 text-xs">
          <span className="font-semibold text-zinc-500 dark:text-zinc-400">
            Production
          </span>
          <span className={`font-medium ${stateClass}`}>{stateWord}</span>
        </div>
        {live ? (
          <>
            <div className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Deploy ·{' '}
              {new Date(
                live.completedAt ?? live.createdAt,
              ).toLocaleDateString('en-US', {
                month: 'short',
                day: 'numeric',
                year: 'numeric',
              })}
            </div>
            <div className="font-mono text-xs text-zinc-500 dark:text-zinc-400">
              {live.release?.commitSha?.slice(0, 8) ?? '—'} ·{' '}
              {live.release?.branch ?? '—'} ·{' '}
              {(liveUrl ?? live.deploymentUrl ?? '').replace(/^https?:\/\//, '')}
            </div>
          </>
        ) : (
          <>
            <div className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Deploy · —
            </div>
            <div className="font-mono text-xs text-zinc-500 dark:text-zinc-400">
              {liveState === 'building'
                ? 'A build is on its way.'
                : 'Nothing is up yet.'}
            </div>
          </>
        )}
      </div>

      {bars.length > 0 ? <BuildHistoryBarStrip builds={bars} /> : null}
    </section>
  );
}
