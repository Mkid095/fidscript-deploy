'use client';

import { useEffect, useState } from 'react';
import { X } from 'lucide-react';

import { StatusLabel, ScrollArea } from '@/components/design/ui';
import { toDeployStatus, STATUS_LABEL } from '@/lib/deployments/status';
import { browserApi } from '@/lib/api/browser';
import type { Deployment } from '@/lib/api/resources';
import { DeploymentEnvironmentPanel } from '@/components/project/deployment-env-panel';

// The status words and their outcome labels live in a server-safe module;
// re-exported here so the screens that already import them from the
// slide-over keep working.
export { toDeployStatus, STATUS_LABEL } from '@/lib/deployments/status';

/**
 * The deployment inspector slide-over, ported from the FIDSCRIPTUI design
 * (`App.tsx`, the fixed right panel).
 *
 * Takes the console's real `Deployment` and loads its log through the same
 * endpoint the platform reads — over the proxy, so a client component never
 * touches a `server-only` module.
 */
export function DeploymentSlideOver({
  deployment,
  projectName,
  projectSlug,
  onClose,
}: {
  deployment: Deployment;
  projectName: string;
  /** The project's slug, when the panel may point at the project's own screens. */
  projectSlug?: string;
  onClose: () => void;
}) {
  const [logs, setLogs] = useState<string>('');
  const [loading, setLoading] = useState(true);

  const status = toDeployStatus(deployment.status);
  const commit = deployment.release?.commitSha ?? '—';
  const branch = deployment.release?.branch ?? '—';

  const durationSec =
    deployment.createdAt && deployment.completedAt
      ? Math.round(
          (new Date(deployment.completedAt).getTime() -
            new Date(deployment.createdAt).getTime()) /
            1000,
        )
      : null;

  // The log is the one piece the list view does not carry.
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    browserApi
      .get<{ logs: string }>(
        `/projects/${deployment.projectId}/deployments/${deployment.id}/logs`,
      )
      .then((result) => {
        if (cancelled) return;
        setLogs(result?.logs ?? '');
        setLoading(false);
      })
      .catch(() => {
        if (cancelled) return;
        setLogs('');
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [deployment.projectId, deployment.id]);

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-xs">
      <div className="w-full max-w-lg bg-white dark:bg-zinc-950 border-l border-zinc-200 dark:border-zinc-800 h-full flex flex-col">
        <div className="px-6 py-4 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              {projectName} · <span className="font-mono">{commit}</span>
            </h3>
            <div className="mt-0.5 text-xs text-zinc-500 font-mono tabular-nums">
              {branch} · {new Date(deployment.createdAt).toLocaleString()}
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-md text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <ScrollArea
          orientation="vertical"
          className="flex-1 min-h-0 p-6 space-y-6"
        >
          <div className="flex items-center justify-between border-b border-zinc-200 dark:border-zinc-800 pb-4 text-xs">
            <StatusLabel status={status} labelOverride={STATUS_LABEL[status]} />
            <span className="font-mono tabular-nums text-zinc-500">
              {durationSec !== null ? `Duration: ${durationSec}s` : 'Still running'}
            </span>
          </div>

          <div className="space-y-2">
            <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
              Build &amp; rollout log
            </div>
            {projectSlug ? (
              <DeploymentEnvironmentPanel
                envValidation={deployment.envValidation}
                projectSlug={projectSlug}
              />
            ) : null}
            <pre className="p-4 rounded-lg bg-zinc-950 border border-zinc-800 text-xs font-mono text-zinc-200 leading-relaxed whitespace-pre-wrap">
              {loading
                ? 'Loading the log…'
                : logs.trim().length > 0
                  ? logs
                  : 'The platform has no log for this deployment yet.'}
            </pre>
          </div>
        </ScrollArea>
      </div>
    </div>
  );
}
