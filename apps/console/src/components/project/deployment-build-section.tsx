'use client';

import { useEffect, useState } from 'react';

import { browserApi } from '@/lib/api/browser';
import { StatusLabel } from '@/components/design/ui';
import {
  STATUS_LABEL,
  toDeployStatus,
} from '@/components/deployment/deployment-slide-over';
import { BuildLogViewer } from '@/components/project/build-log-viewer';

interface DeploymentSnapshot {
  id: string;
  status: string;
  deploymentUrl: string | null;
  release?: {
    buildDurationMs: number | null;
    version: string | null;
  } | null;
}

/**
 * The build, alive.
 *
 * While the deployment is on its way — queued, building, starting — the
 * status and the log are asked for again every couple of seconds, so the
 * screen shows the build instead of a photograph of its beginning. Once it
 * is over, the asking stops.
 */
export function DeploymentBuildSection({
  projectId,
  deploymentId,
  initialStatus,
  initialLogs,
}: {
  projectId: string;
  deploymentId: string;
  initialStatus: string;
  initialLogs: string;
}) {
  const [status, setStatus] = useState(initialStatus);
  const [logs, setLogs] = useState(initialLogs);
  const [durationMs, setDurationMs] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const poll = async () => {
      try {
        const deployment = await browserApi.get<DeploymentSnapshot>(
          `/projects/${projectId}/deployments/${deploymentId}`,
        );
        if (cancelled) return;
        setStatus(deployment.status);
        setDurationMs(deployment.release?.buildDurationMs ?? null);
        const log = await browserApi
          .get<{
            logs: string;
          }>(`/projects/${projectId}/deployments/${deploymentId}/logs`)
          .catch(() => ({ logs: '' }));
        if (!cancelled) {
          setLogs((current) =>
            (log.logs ?? '').length >= current.length
              ? log.logs ?? ''
              : current,
          );
        }
        const done = ['SUCCESS', 'READY', 'FAILED', 'STOPPED', 'CANCELLED'].includes(
          deployment.status.toUpperCase(),
        );
        if (!done) timer = setTimeout(poll, 2500);
      } catch {
        if (!cancelled) timer = setTimeout(poll, 5000);
      }
    };

    poll();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [projectId, deploymentId]);

  const mapped = toDeployStatus(status);

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <StatusLabel
          status={mapped}
          labelOverride={
            status.toUpperCase() === 'STOPPED' ? 'Stopped' : STATUS_LABEL[mapped]
          }
        />
        {status.toUpperCase() === 'SUCCESS' && durationMs ? (
          <span className="text-xs text-zinc-500 dark:text-zinc-400">
            built in {Math.round(durationMs / 100) / 10}s
          </span>
        ) : null}
      </div>
      <BuildLogViewer logs={logs} status={status} durationMs={durationMs} />
    </div>
  );
}
