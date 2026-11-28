'use client';

import { useState, useTransition } from 'react';

import Link from 'next/link';

import { redeployAction } from '@/app/(project)/projects/[projectId]/deployments/actions';

/**
 * The quick path on the new-deployment screen.
 *
 * A project that has deployed before does not redo the four-step wizard for
 * the same source: one press builds the latest commit of the branch it was
 * last built on, and the history screen is one link away for the failed
 * attempts, the rollbacks and the logs.
 */
export function QuickRedeploy({
  projectId,
  projectSlug,
  version,
  lastFailed,
  gitUrl,
  branch,
}: {
  projectId: string;
  projectSlug: string;
  version: string;
  lastFailed: boolean;
  gitUrl: string;
  branch: string;
}) {
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const redeploy = () => {
    setError(null);
    startTransition(async () => {
      const result = await redeployAction(projectId, { gitUrl, branch });
      if (result.error) setError(result.error);
      else window.location.reload();
    });
  };

  return (
    <section className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800/80 dark:bg-zinc-900/40">
      <div className="min-w-0">
        <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
          {lastFailed
            ? `The last attempt (${version}) failed — the same source, tried again.`
            : `Already at ${version} — the same source, the newest commit.`}
        </p>
        <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
          One press builds it. The wizard below is for when the source, the
          branch or the settings change.
        </p>
      </div>
      <div className="flex items-center gap-3">
        <Link
          href={`/projects/${projectSlug}/deployments`}
          className="text-xs text-orange-600 hover:underline dark:text-orange-400"
        >
          The deployments
        </Link>
        <button
          type="button"
          onClick={redeploy}
          disabled={pending || !gitUrl}
          className="rounded-md bg-orange-500 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-orange-600 disabled:opacity-40"
        >
          {pending ? 'Building…' : 'Redeploy'}
        </button>
      </div>
      {error ? <p className="w-full text-xs text-rose-600 dark:text-rose-400">{error}</p> : null}
    </section>
  );
}
