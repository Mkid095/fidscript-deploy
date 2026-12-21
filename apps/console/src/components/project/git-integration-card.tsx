'use client';

import { useState, useTransition } from 'react';

import Link from 'next/link';

import type { GitIntegrationStatus } from '@/lib/api/resources';
import {
  reconnectWebhookAction,
  setAutoDeployAction,
} from '@/app/(project)/projects/[projectId]/deployments/actions';

/**
 * The project's Git, on the deployments screen.
 *
 * What is connected and what is live: the account, the repository and
 * branch, the commit that is live, whether pushes deploy, and whether the
 * webhook that carries them is registered. Every line is the platform's
 * own answer, not a guess.
 *
 * The controls: the auto-deploy switch, and the webhook (re-)registration.
 */
export function GitIntegrationCard({
  projectId,
  status,
  liveUrl,
}: {
  status: GitIntegrationStatus;
  projectId: string;
  liveUrl: string | null;
}) {
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const repo = status.repository
    ? status.repository
        .replace(/^https?:\/\/(www\.)?github\.com\//, '')
        .replace(/\.git$/, '')
    : null;

  const setAutoDeploy = (enabled: boolean) => {
    setError(null);
    startTransition(async () => {
      const result = await setAutoDeployAction(projectId, enabled);
      if (result.error) setError(result.error);
      else window.location.reload();
    });
  };

  const reconnect = () => {
    setError(null);
    startTransition(async () => {
      const result = await reconnectWebhookAction(projectId);
      if (result.error) setError(result.error);
      else window.location.reload();
    });
  };

  const ahead =
    status.lastCommit &&
    status.lastDeployedCommit &&
    status.lastCommit.sha !== status.lastDeployedCommit;

  return (
    <section className="space-y-5 rounded-lg border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-zinc-900/40">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Git
            </h2>
            <span className="font-mono text-xs text-orange-600 dark:text-orange-400">
              {repo ?? 'Not linked'}
            </span>
          </div>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            {ahead
              ? `The newest commit is not live yet — the next push builds it on its own.`
              : status.repository
                ? 'Production is synchronized with the latest commit — every push to this branch deploys by itself.'
                : 'No repository is connected to this project yet. Link GitHub, and the first deploy registers the push webhook that carries every later push to a build.'}
          </p>
        </div>

        {status.connected ? (
          <Link
            href={`/settings/integrations`}
            className="text-xs font-medium text-orange-600 hover:underline dark:text-orange-400"
          >
            Manage GitHub
          </Link>
        ) : (
          <Link
            href={`/settings/integrations`}
            className="text-xs font-medium text-orange-600 hover:underline dark:text-orange-400"
          >
            Connect GitHub
          </Link>
        )}
      </div>

      <div className="grid grid-cols-2 gap-4 border-b border-zinc-200 py-4 text-xs dark:border-zinc-800/80 sm:grid-cols-4">
        <div>
          <div className="text-zinc-500 dark:text-zinc-400">Account</div>
          <div className="mt-1 font-medium text-orange-600 dark:text-orange-400">
            {status.account ?? 'Not connected'}
          </div>
        </div>
        <div>
          <div className="text-zinc-500 dark:text-zinc-400">Branch</div>
          <div className="mt-1 font-mono text-zinc-900 dark:text-zinc-100">
            {status.branch}
          </div>
        </div>
        <div>
          <div className="text-zinc-500 dark:text-zinc-400">What is live</div>
          <div className="mt-1 font-mono text-zinc-900 dark:text-zinc-100">
            {status.lastDeployedCommit
              ? status.lastDeployedCommit.slice(0, 7)
              : '—'}
          </div>
        </div>
        <div>
          <div className="text-zinc-500 dark:text-zinc-400">Webhook</div>
          <div className="mt-1 font-mono text-zinc-500 dark:text-zinc-400">
            {status.webhook.registered
              ? `Registered${
                  status.webhook.hookId ? ` #${status.webhook.hookId}` : ''
                }`
              : 'Not registered'}
          </div>
        </div>
      </div>

      {status.tokenNote ? (
        <p className="text-xs text-rose-600 dark:text-rose-400">
          {status.tokenNote}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <button
            type="button"
            role="switch"
            aria-checked={status.autoDeploy}
            disabled={pending || !status.repository}
            onClick={() => setAutoDeploy(!status.autoDeploy)}
            className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors disabled:cursor-not-allowed ${
              status.autoDeploy ? 'bg-orange-500' : 'bg-zinc-300 dark:bg-zinc-700'
            }`}
          >
            <span
              className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                status.autoDeploy ? 'translate-x-4' : 'translate-x-0'
              }`}
            />
          </button>
          <span className="text-xs text-zinc-700 dark:text-zinc-300">
            Deploy on push
            <span className="mt-0.5 block text-[11px] font-normal text-zinc-500 dark:text-zinc-400">
              {status.autoDeploy
                ? 'On by default — commit and push, the branch builds and ships on its own. No manual deploy.'
                : 'Off — pushes are recorded but ignored. Switch it on, or deploy by hand.'}
            </span>
          </span>
        </div>

        {status.repository ? (
          <button
            type="button"
            onClick={reconnect}
            disabled={pending}
            className="inline-flex items-center gap-1.5 rounded-md border border-zinc-200 px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            <span aria-hidden>↻</span>
            <span>Re-register webhook</span>
          </button>
        ) : null}
      </div>

      {liveUrl ? (
        <p className="break-all font-mono text-xs text-zinc-500 dark:text-zinc-400">
          {liveUrl}
        </p>
      ) : null}

      {error ? (
        <p className="text-xs text-rose-600 dark:text-rose-400">{error}</p>
      ) : null}
    </section>
  );
}
