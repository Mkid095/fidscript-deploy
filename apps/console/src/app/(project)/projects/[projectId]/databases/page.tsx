import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ExternalLink } from 'lucide-react';

import { getInstantApp, getProject } from '@/lib/api/project';
import { getDatabases } from '@/lib/api/resources';

export const metadata = { title: 'Databases' };

/**
 * The project's databases.
 *
 * Two things hold this project's data, and this page is the way to both:
 *
 * - the project's **Instant app** — its data, its schema, its console —
 *   linked straight into Instant's own console with the app id in the link,
 *   so it opens on _this_ project's app and not on a list;
 * - a managed Postgres, when the project needs a raw connection.
 */
export default async function ProjectDatabasesPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;

  const project = await getProject(projectId).catch(() => null);
  if (!project) redirect('/projects');

  const [databases, instant] = await Promise.all([
    getDatabases(project.id).catch(() => []),
    getInstantApp(project.id).catch(() => null),
  ]);

  // The door into Instant's console, opened on THIS project's app. Instant's
  // own dashboard takes the app id as its `app` query parameter.
  const appConsoleUrl =
    instant?.dashboardUrl && instant.app
      ? `${instant.dashboardUrl.replace(/\/+$/, '')}/dash?app=${instant.app.appId}`
      : null;
  const backendConsoleUrl = instant?.dashboardUrl
    ? `${instant.dashboardUrl.replace(/\/+$/, '')}/dash`
    : null;

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-6 py-8 lg:px-10">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
          Databases
        </h1>
        <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
          Where this project&apos;s data lives, and the doors to it.
        </p>
      </div>

      {/* The data plane */}
      <section className="p-6 rounded-lg border border-zinc-200 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/40 space-y-4">
        <div>
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            The backend — the project&apos;s data plane
          </h2>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            The tables, the schema, the users and the files. They live in
            Instant&apos;s own console.
          </p>
        </div>

        <div className="pt-4 border-t border-zinc-200 dark:border-zinc-800/80 flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-3">
              <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                {instant?.app ? instant.app.title : project.name}
              </span>
              <span
                className={`text-xs font-medium ${instant?.app ? 'text-emerald-600 dark:text-emerald-400' : 'text-zinc-500 dark:text-zinc-400'}`}
              >
                {instant?.app ? 'Active' : 'Not configured'}
              </span>
            </div>
            <div className="mt-1 text-xs font-mono text-zinc-500 dark:text-zinc-400">
              {instant?.app
                ? instant.app.appId
                : 'No Instant app attached yet'}
            </div>
          </div>

          {instant?.app ? (
            appConsoleUrl ? (
              <a
                href={appConsoleUrl}
                target="_blank"
                rel="noreferrer"
                className="px-4 py-2 text-xs font-medium rounded-md bg-orange-500 hover:bg-orange-600 text-white inline-flex items-center gap-1.5"
              >
                <span>Open this app in Instant</span>
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
            ) : null
          ) : (
            <Link
              href={`/projects/${project.slug}/backend`}
              className="px-4 py-2 text-xs font-medium rounded-md bg-orange-500 hover:bg-orange-600 text-white"
            >
              Provision Instant backend
            </Link>
          )}
        </div>

        {backendConsoleUrl ? (
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            The whole backend-as-a-service console — every application,
            settings and backups — is{' '}
            <span className="text-orange-600 dark:text-orange-400 font-mono">
              {backendConsoleUrl.replace(/^https?:\/\//, '')}
            </span>
            .
          </p>
        ) : null}
      </section>

      {/* Managed Postgres */}
      <section className="p-6 rounded-lg border border-zinc-200 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/40 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Managed Postgres
            </h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              A raw connection, when the project needs one.
            </p>
          </div>
          {databases.length > 0 ? (
            <span
              className={`text-xs font-medium ${
                databases[0].status === 'ready'
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-amber-600 dark:text-amber-400'
              }`}
            >
              {databases[0].status}
            </span>
          ) : null}
        </div>

        {databases.length === 0 ? (
          <div className="p-6 rounded-md border border-dashed border-zinc-200 dark:border-zinc-800 text-xs text-zinc-500 dark:text-zinc-400">
            No database yet. A managed Postgres is created for the project
            when it needs one.
          </div>
        ) : (
          <div className="space-y-3">
            {databases.map((database) => (
              <div
                key={database.id}
                className="p-4 rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 flex flex-wrap items-center justify-between gap-4"
              >
                <div>
                  <div className="text-sm font-mono font-semibold text-zinc-900 dark:text-zinc-100">
                    {database.name}
                  </div>
                  <div className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                    {database.type} {database.version} ·{' '}
                    {database.environment} · {database.size}
                  </div>
                  <div className="mt-2 text-xs font-mono text-zinc-600 dark:text-zinc-300 break-all">
                    {database.username}@{database.host}:{database.port}
                  </div>
                </div>

                <span
                  className={`text-xs font-medium ${
                    database.status === 'ready'
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-amber-600 dark:text-amber-400'
                  }`}
                >
                  {database.status}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
