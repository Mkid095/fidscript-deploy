'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';

import { ConfirmDialog } from '@/components/ui/dialog';

import {
  destroyDeploymentAction,
  redeployAction,
  restartDeploymentAction,
  rollbackDeploymentAction,
  setAutoDeployAction,
  stopDeploymentAction,
} from '@/app/(project)/projects/[projectId]/deployments/actions';

const GHOST =
  'rounded-md border border-zinc-200 dark:border-zinc-800 px-3.5 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 dark:text-zinc-300 dark:hover:bg-zinc-800';

/**
 * What can be done to a deployment.
 *
 * The buttons that apply are the ones that apply: a deployment that is
 * running cannot be started again, and one that is stopped cannot be
 * stopped twice.
 */
export function DeploymentActions({
  projectId,
  deploymentId,
  status,
  autoDeploy,
  gitUrl,
  branch,
}: {
  projectId: string;
  deploymentId: string;
  status: string;
  autoDeploy: boolean;
  /** The source it was built from — what a redeploy builds again. */
  gitUrl?: string | null;
  branch?: string | null;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [pending, startTransition] = useTransition();

  const run = (
    action: () => Promise<{ ok?: boolean; error?: string }>,
  ) => {
    setError(null);
    startTransition(async () => {
      const result = await action();
      if (result.error) {
        setError(result.error);
        return;
      }
      router.refresh();
    });
  };

  const running =
    status.toUpperCase() === 'SUCCESS' ||
    status.toUpperCase() === 'DEPLOYING' ||
    status.toUpperCase() === 'BUILDING';
  const stopped =
    status.toUpperCase() === 'STOPPED' || status.toUpperCase() === 'FAILED';

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {running ? (
          <button
            type="button"
            disabled={pending}
            onClick={() =>
              run(() => stopDeploymentAction(projectId, deploymentId))
            }
            className={GHOST}
          >
            Stop it
          </button>
        ) : null}
        {stopped ? (
          <button
            type="button"
            disabled={pending}
            onClick={() =>
              run(() => restartDeploymentAction(projectId, deploymentId))
            }
            className={GHOST}
          >
            Start it again
          </button>
        ) : null}
        <button
          type="button"
          disabled={pending}
          onClick={() =>
            run(() => rollbackDeploymentAction(projectId, deploymentId))
          }
          className={GHOST}
        >
          Roll back
        </button>
        <button
          type="button"
          disabled={!gitUrl || pending}
          onClick={() =>
            run(() =>
              redeployAction(projectId, {
                gitUrl: gitUrl ?? '',
                branch: branch ?? 'main',
              }),
            )
          }
          className={GHOST}
        >
          Deploy it again
        </button>
        <button
          type="button"
          onClick={() => setConfirming(true)}
          className="rounded-md border border-rose-500/40 px-3.5 py-1.5 text-xs font-medium text-rose-600 hover:bg-rose-500/5 dark:border-rose-500/40 dark:text-rose-400"
        >
          Remove it
        </button>
      </div>

      <ConfirmDialog
        open={confirming}
        onClose={() => setConfirming(false)}
        onConfirm={() =>
          run(() => destroyDeploymentAction(projectId, deploymentId))
        }
        title="Remove this deployment?"
        body="The container, the image and the record are gone. This cannot be undone."
        confirmLabel="Remove it for good"
        pending={pending}
      />

      <div className="flex items-center gap-3">
        <button
          type="button"
          role="switch"
          aria-checked={autoDeploy}
          disabled={pending}
          onClick={() => run(() => setAutoDeployAction(projectId, !autoDeploy))}
          className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors ${
            autoDeploy ? 'bg-orange-500' : 'bg-zinc-300 dark:bg-zinc-700'
          }`}
        >
          <span
            className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
              autoDeploy ? 'translate-x-4' : 'translate-x-0'
            }`}
          />
        </button>
        <span className="text-xs text-zinc-700 dark:text-zinc-300">
          Deploy on every push
        </span>
      </div>

      {error ? (
        <p className="text-xs text-rose-600 dark:text-rose-400">{error}</p>
      ) : null}
    </div>
  );
}
