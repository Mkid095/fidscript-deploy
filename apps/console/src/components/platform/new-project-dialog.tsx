'use client';

import { useEffect, useState, useTransition } from 'react';
import { createPortal } from 'react-dom';
import { useRouter } from 'next/navigation';
import { Plus, X } from 'lucide-react';

import { Input } from '@/components/ui/input';
import { ErrorState } from '@/components/ui/feedback';

import { createProjectAction } from '@/app/(platform)/projects/actions';

/**
 * Making a project.
 *
 * A project is a **directory for one application** — you name it, you make
 * it, and you decide what it does from the project itself. Creation asks
 * for nothing but a name; the shape and deployment choices live on the
 * project, not on this screen.
 */
export function NewProjectDialog() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [mounted, setMounted] = useState(false);

  // The overlay is portalled to <body> (below). It cannot render on the
  // server, so wait for the client before portalling — and only then.
  useEffect(() => {
    setMounted(true);
  }, []);

  const create = () => {
    setError(null);
    startTransition(async () => {
      const result = await createProjectAction({ name: name.trim() });
      if (result.error || !result.project) {
        setError(result.error ?? 'The project could not be created.');
        return;
      }
      setOpen(false);
      router.push(`/projects/${result.project.slug}`);
      router.refresh();
    });
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md bg-orange-500 px-3.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-orange-600"
      >
        <Plus className="h-3.5 w-3.5" />
        <span>New project</span>
      </button>

      {open && mounted ? createPortal(
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs">
          <div className="w-full max-w-md space-y-5 rounded-lg border border-zinc-200 bg-white p-6 shadow-xl dark:border-zinc-800 dark:bg-zinc-950">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
                New project
              </h3>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <p className="text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
              A project is a directory for one application. Name it, create
              it, and set up what it does from the project itself.
            </p>

            <div className="space-y-4">
              <Input
                label="Project name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="billing-service"
                autoFocus
                required
              />

              {error ? <ErrorState message={error} /> : null}
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="rounded-md border border-zinc-200 px-4 py-2 text-xs font-medium text-zinc-600 dark:border-zinc-800 dark:text-zinc-300"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!name.trim() || pending}
                onClick={create}
                className="rounded-md bg-orange-500 px-4 py-2 text-xs font-medium text-white hover:bg-orange-600 disabled:opacity-40"
              >
                {pending ? 'Creating…' : 'Create project'}
              </button>
            </div>
          </div>
        </div>,
        document.body
      ) : null}
    </>
  );
}
