'use client';

import { useState } from 'react';

import {
  DeploymentSlideOver,
  STATUS_LABEL,
  toDeployStatus,
} from '@/components/deployment/deployment-slide-over';
import { StatusLabel } from '@/components/design/ui';
import { sayWhen } from '@/lib/events';
import type { Deployment } from '@/lib/api/resources';

/**
 * The project's last deployments, on the overview.
 *
 * Each row is the platform's own record — version, branch, when, state.
 * A press opens the inspector: the slide-over that reads the build log
 * from where the platform keeps it.
 */
export function OverviewDeployments({
  deployments,
  projectName,
}: {
  deployments: Deployment[];
  projectName: string;
}) {
  const [selected, setSelected] = useState<Deployment | null>(null);

  if (deployments.length === 0) return null;

  return (
    <div className="divide-y divide-zinc-200 dark:divide-zinc-800/80">
      {deployments.slice(0, 3).map((deployment) => {
        const status = toDeployStatus(deployment.status);
        return (
          <div
            key={deployment.id}
            onClick={() => setSelected(deployment)}
            className="flex cursor-pointer items-center justify-between gap-4 px-6 py-3 text-xs transition-colors hover:bg-zinc-50 dark:hover:bg-zinc-900/70"
          >
            <div className="min-w-0">
              <div className="font-medium text-zinc-900 dark:text-zinc-100">
                A deployment ·{' '}
                <span className="font-mono text-zinc-500 dark:text-zinc-400">
                  {deployment.release?.version ??
                    deployment.release?.commitSha?.slice(0, 8) ??
                    'no version'}
                </span>
              </div>
              <div className="mt-0.5 text-zinc-500 dark:text-zinc-400">
                {deployment.release?.branch ?? 'no branch'}
                {deployment.completedAt ?? deployment.createdAt
                  ? ` · ${sayWhen(deployment.completedAt ?? deployment.createdAt)}`
                  : ''}
              </div>
            </div>
            <StatusLabel
              status={status}
              labelOverride={STATUS_LABEL[status]}
            />
          </div>
        );
      })}
      {selected ? (
        <DeploymentSlideOver
          deployment={selected}
          projectName={projectName}
          onClose={() => setSelected(null)}
        />
      ) : null}
    </div>
  );
}
