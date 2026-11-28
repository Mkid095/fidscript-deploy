import { redirect } from 'next/navigation';

import { getProject } from '@/lib/api/project';
import { getFunctions } from '@/lib/api/resources';

export const metadata = { title: 'Functions' };

/**
 * The project's functions.
 *
 * A function is a piece of code the platform runs for you — a webhook, a
 * scheduled job, a background job.
 */
export default async function ProjectFunctionsPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;

  const project = await getProject(projectId).catch(() => null);
  if (!project) redirect('/projects');

  const functions = await getFunctions(project.id).catch(() => []);

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-6 py-8 lg:px-10">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
          Functions
        </h1>
        <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
          {functions.length === 1
            ? 'One function in this project.'
            : `${functions.length} functions in this project.`}
        </p>
      </div>

      <section className="p-6 rounded-lg border border-zinc-200 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/40">
        {functions.length === 0 ? (
          <div className="p-6 rounded-md border border-dashed border-zinc-200 dark:border-zinc-800 text-center text-xs text-zinc-500 dark:text-zinc-400">
            No functions yet. A function is code the platform runs for you —
            a webhook, a schedule, a background job.
          </div>
        ) : (
          <ul className="divide-y divide-zinc-200 dark:divide-zinc-800/80">
            {functions.map((fn) => (
              <li
                key={fn.id}
                className="flex flex-wrap items-center justify-between gap-3 py-3"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm text-zinc-900 dark:text-zinc-100">
                    {fn.name}
                  </p>
                  <p className="mt-0.5 truncate text-xs text-zinc-500 dark:text-zinc-400">
                    {fn.runtime ?? 'nodejs'}
                  </p>
                </div>
                {fn.status ? (
                  <span
                    className={`text-xs font-medium ${
                      fn.status === 'active'
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-zinc-500 dark:text-zinc-400'
                    }`}
                  >
                    {fn.status}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
