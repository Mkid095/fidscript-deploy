'use client';

import { useEffect, useState, useTransition } from 'react';

import { ErrorState } from '@/components/ui/feedback';

import { updateGeneralAction } from '@/app/(project)/projects/[projectId]/settings/actions';

/**
 * The project's name and description.
 *
 * The slug is **not** editable here — it is in the URL of every screen that
 * belongs to this project, so changing it would break the links people
 * have already shared.
 */
export function ProjectGeneralForm({
  projectId,
  name,
  description,
  slug,
}: {
  projectId: string;
  name: string;
  description: string;
  slug: string;
}) {
  const [values, setValues] = useState({ name, description });

  // The server is the truth: a field the browser restored must not be
  // able to change what is saved.
  useEffect(() => {
    setValues({ name, description });
  }, [name, description]);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [pending, startTransition] = useTransition();

  const save = () => {
    setError(null);
    setSaved(false);
    startTransition(async () => {
      const result = await updateGeneralAction(projectId, values);
      if (result.error) setError(result.error);
      else setSaved(true);
    });
  };

  const inputClass =
    'w-full px-3 py-2 text-xs rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950';

  return (
    <div className="max-w-xl space-y-4">
      <div>
        <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1">
          Name
        </label>
        <input
          type="text"
          value={values.name}
          onChange={(event) =>
            setValues({ ...values, name: event.target.value })
          }
          className={inputClass}
        />
      </div>

      <div>
        <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1">
          Description
        </label>
        <input
          type="text"
          value={values.description}
          onChange={(event) =>
            setValues({ ...values, description: event.target.value })
          }
          className={inputClass}
        />
        <p className="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400">
          What this project is for. Optional.
        </p>
      </div>

      <div>
        <label className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1">
          Slug
        </label>
        <input
          type="text"
          disabled
          value={slug}
          className="w-full px-3 py-2 text-xs font-mono rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-100 dark:bg-zinc-900 text-zinc-500 cursor-not-allowed"
        />
        <p className="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400">
          It is in every link to this project.
        </p>
      </div>

      {error ? <ErrorState message={error} /> : null}
      {saved ? (
        <p className="text-xs text-emerald-600 dark:text-emerald-400">
          Saved.
        </p>
      ) : null}

      <button
        type="button"
        onClick={save}
        disabled={pending || !values.name.trim()}
        className="px-4 py-2 text-xs font-medium rounded-md bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950 hover:bg-zinc-800 dark:hover:bg-zinc-200 disabled:opacity-40"
      >
        {pending ? 'Saving…' : 'Save'}
      </button>
    </div>
  );
}
