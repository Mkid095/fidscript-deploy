'use client';

import { useState, useTransition } from 'react';

import {
  attachDomainAction,
  detachDomainAction,
} from '@/app/(project)/projects/[projectId]/deployments/[deploymentId]/actions';

const GHOST =
  'rounded-md border border-zinc-200 dark:border-zinc-800 px-3.5 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 dark:text-zinc-300 dark:hover:bg-zinc-800';
const FIELD =
  'w-full px-3 py-2 text-xs rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-orange-500/40';

/**
 * The names this deployment answers on.
 *
 * The project's domains are listed; one of them can be pointed at this
 * deployment, and one that is pointed can be taken back off. The routing
 * follows the moment it is done — that is the platform's work, not the
 * operator's.
 */
export function DeploymentDomains({
  projectId,
  deploymentId,
  domains,
}: {
  projectId: string;
  deploymentId: string;
  domains: Array<{ id: string; domain: string; deploymentId: string | null }>;
}) {
  const [chosen, setChosen] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const attached = domains.filter(
    (entry) => entry.deploymentId === deploymentId,
  );
  const available = domains.filter(
    (entry) => entry.deploymentId !== deploymentId && !entry.deploymentId,
  );

  const attach = () => {
    setError(null);
    if (!chosen) return;
    startTransition(async () => {
      const result = await attachDomainAction(projectId, deploymentId, chosen);
      if (result.error) setError(result.error);
      else window.location.reload();
    });
  };

  const detach = (domainId: string) => {
    setError(null);
    startTransition(async () => {
      const result = await detachDomainAction(projectId, domainId);
      if (result.error) setError(result.error);
      else window.location.reload();
    });
  };

  return (
    <div className="space-y-3">
      {attached.length > 0 ? (
        <ul className="divide-y divide-zinc-200 dark:divide-zinc-800/80">
          {attached.map((entry) => (
            <li
              key={entry.id}
              className="flex items-center justify-between gap-3 py-2"
            >
              <span className="truncate font-mono text-xs text-zinc-900 dark:text-zinc-100">
                {entry.domain}
              </span>
              <button
                type="button"
                onClick={() => detach(entry.id)}
                disabled={pending}
                className={GHOST}
              >
                Take it off
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          The deployment answers on its own address under the platform&apos;s
          domain. A name of the project&apos;s own can be pointed here.
        </p>
      )}

      {available.length > 0 ? (
        <div className="flex flex-wrap items-end gap-2">
          <div className="grow max-w-xs">
            <label
              htmlFor="domain-attach"
              className="mb-1.5 block text-xs font-medium text-zinc-700 dark:text-zinc-300"
            >
              A domain of the project
            </label>
            <select
              id="domain-attach"
              value={chosen}
              onChange={(event) => setChosen(event.target.value)}
              className={FIELD}
            >
              <option value="">Choose a domain…</option>
              {available.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.domain}
                </option>
              ))}
            </select>
          </div>
          <button
            type="button"
            onClick={attach}
            disabled={!chosen || pending}
            className={GHOST}
          >
            Point it here
          </button>
        </div>
      ) : null}

      {error ? (
        <p className="text-xs text-rose-600 dark:text-rose-400">{error}</p>
      ) : null}
    </div>
  );
}
