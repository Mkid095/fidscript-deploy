'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';

import { ErrorState } from '@/components/ui/feedback';

import {
  archiveProjectAction,
  deleteProjectAction,
} from '@/app/(project)/projects/[projectId]/settings/actions';

/**
 * The dangerous end of the settings.
 *
 * Archiving stops the project and keeps everything in it. Deleting does not
 * — so it asks for the project's name, typed out, before it will do it.
 */
export function ProjectDangerZone({
  projectId,
  name,
  status,
}: {
  projectId: string;
  name: string;
  status: string;
}) {
  const router = useRouter();
  const [confirmation, setConfirmation] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const run = (
    action: () => Promise<{ ok?: boolean; error?: string }>,
    gone = false,
  ) => {
    setError(null);
    startTransition(async () => {
      const result = await action();
      if (result.error) setError(result.error);
      else if (gone) router.push('/projects');
    });
  };

  const archived = status === 'ARCHIVED';

  return (
    <section className="p-6 rounded-lg border border-rose-500/30 bg-rose-500/5 space-y-5">
      <div>
        <h2 className="text-sm font-semibold text-rose-600 dark:text-rose-400">
          Danger zone
        </h2>
        <p className="text-xs text-zinc-600 dark:text-zinc-400">
          Irreversible actions on {name}.
        </p>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-rose-500/20">
        <div>
          <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
            Archive this project
          </div>
          <div className="text-xs text-zinc-500 dark:text-zinc-400">
            {archived
              ? 'It is stopped where it is. Everything it has is kept.'
              : 'It stops where it is. Everything it has is kept, and it can be restored.'}
          </div>
        </div>
        <button
          type="button"
          onClick={() => run(() => archiveProjectAction(projectId))}
          disabled={archived || pending}
          className="px-3.5 py-1.5 text-xs font-medium rounded-md border border-zinc-300 dark:border-zinc-700 hover:bg-white dark:hover:bg-zinc-900 disabled:opacity-40"
        >
          {archived ? 'Archived' : pending ? 'Working…' : 'Archive this project'}
        </button>
      </div>

      <div className="space-y-3">
        <div>
          <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
            Delete this project
          </div>
          <div className="text-xs text-zinc-500 dark:text-zinc-400">
            Deleting stops its live site and removes its project-owned
            hosting resources. Its records are kept for 30 days, so the
            project can be restored and relit from the stored build; after
            that everything is removed. Type{' '}
            <code className="font-mono font-semibold text-zinc-900 dark:text-zinc-100">
              {name}
            </code>{' '}
            to confirm permanent deletion.
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={confirmation}
            onChange={(event) => setConfirmation(event.target.value)}
            placeholder={name}
            disabled={archived}
            className="flex-1 min-w-[180px] px-3 py-1.5 text-xs rounded-md border border-rose-500/30 bg-white dark:bg-zinc-950 disabled:opacity-40"
          />
          <button
            type="button"
            disabled={confirmation !== name || archived || pending}
            onClick={() => run(() => deleteProjectAction(projectId), true)}
            className="px-4 py-1.5 text-xs font-medium rounded-md bg-rose-600 hover:bg-rose-700 disabled:opacity-40 text-white transition-colors"
          >
            {pending ? 'Deleting…' : 'Delete permanently'}
          </button>
        </div>
      </div>

      {error ? <ErrorState message={error} /> : null}
    </section>
  );
}
