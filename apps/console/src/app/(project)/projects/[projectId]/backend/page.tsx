import Link from 'next/link';
import { redirect } from 'next/navigation';

import {
  getInstantApp,
  getProject,
  getProjectBuckets,
} from '@/lib/api/project';
import { CopyButton } from '@/components/design/ui';
import { BackendProvisionButton } from '@/components/project/backend-provision-button';

export const metadata = { title: 'Backend' };

/**
 * The project's backend.
 *
 * The data, the schema, the users, the permissions and the files live in
 * **Instant's own console**. FIDScript does not build those screens — the
 * project's page says where the console is, and stops there.
 */
export default async function ProjectBackendPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;

  const project = await getProject(projectId).catch(() => null);
  if (!project) redirect('/projects');

  const [instant, buckets] = await Promise.all([
    getInstantApp(project.id).catch(() => null),
    getProjectBuckets(project.id).catch(() => []),
  ]);
  const base = `/projects/${project.slug}`;

  // The door opens on THIS project's app — Instant's dashboard takes the
  // app id as its `app` query parameter.
  const appConsoleUrl =
    instant?.dashboardUrl && instant.app
      ? `${instant.dashboardUrl.replace(/\/+$/, '')}/dash?app=${instant.app.appId}`
      : null;

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-6 py-8 lg:px-10">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
          Backend
        </h1>
        <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
          Where this project&apos;s data, users and files live.
        </p>
      </div>

      {/* The app, or the way to make one */}
      <section className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-zinc-900/40">
        {instant?.app ? (
          <>
            <div className="min-w-0">
              <div className="flex items-center gap-3">
                <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
                  {instant.app.title}
                </h2>
                <span className="text-xs font-medium text-emerald-600 dark:text-emerald-400">
                  {instant.app.status}
                </span>
              </div>
              <div className="mt-1 flex items-center gap-2 text-xs font-mono text-zinc-500 dark:text-zinc-400">
                <span className="break-all">{instant.app.appId}</span>
                <CopyButton value={instant.app.appId} label="Copy ID" />
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-3">
              <Link
                href={`${base}/connect`}
                className="rounded-md border border-zinc-200 px-3.5 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                Connect SDK
              </Link>
              {appConsoleUrl ? (
                <a
                  href={appConsoleUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-md bg-orange-500 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-orange-600"
                >
                  <span>Open the console</span>
                  <span aria-hidden>↗</span>
                </a>
              ) : null}
            </div>
          </>
        ) : (
          <div className="flex w-full flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                No Instant application yet
              </h2>
              <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                {instant?.available
                  ? 'Provision a dedicated real-time backend with tables, auth, permissions, and file storage.'
                  : 'The platform holds no Instant credential, so a backend cannot be created yet.'}
              </p>
            </div>
            {instant?.available ? (
              <BackendProvisionButton projectId={project.id} />
            ) : null}
          </div>
        )}
      </section>

      {/* What is real here: the buckets */}
      {instant?.app ? (
        <div className="grid grid-cols-1 rounded-lg border border-zinc-200 bg-white dark:border-zinc-800/80 dark:bg-zinc-900/40 sm:grid-cols-4 sm:divide-x sm:divide-zinc-200 dark:sm:divide-zinc-800/80">
          <div className="p-5">
            <div className="text-xs text-zinc-500 dark:text-zinc-400">
              Storage buckets
            </div>
            <div className="mt-1.5 text-xl font-mono font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
              {buckets.length}
            </div>
          </div>
        </div>
      ) : null}

      {/* What lives there */}
      <section className="overflow-hidden rounded-lg border border-zinc-200 bg-white dark:border-zinc-800/80 dark:bg-zinc-900/40">
        <div className="border-b border-zinc-200 px-6 py-4 dark:border-zinc-800/80">
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            What lives here
          </h2>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            The console that opens is Instant&apos;s. FIDScript does not build
            these screens.
          </p>
        </div>

        <div className="divide-y divide-zinc-200 text-xs dark:divide-zinc-800/80">
          {[
            { name: 'The data', desc: 'The tables and the rows.' },
            { name: 'The schema', desc: 'What a row looks like.' },
            {
              name: 'The users',
              desc: 'Who exists, and how they sign in.',
            },
            {
              name: 'The permissions',
              desc: 'Who may read and who may write.',
            },
            {
              name: 'The files',
              desc: 'The object storage and signed URLs.',
            },
          ].map((item) => (
            <div
              key={item.name}
              className="flex items-center justify-between gap-4 px-6 py-3.5"
            >
              <span className="font-medium text-zinc-900 dark:text-zinc-100">
                {item.name}
              </span>
              <span className="text-zinc-500 dark:text-zinc-400">
                {item.desc}
              </span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
