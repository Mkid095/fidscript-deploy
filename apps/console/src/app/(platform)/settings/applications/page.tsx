import Link from 'next/link';

import { applications } from '@/lib/api/platform';
import { registryScopes } from '@/lib/api/registry';
import { Badge, EmptyState, ErrorState } from '@/components/ui/feedback';
import { SettingsTabs } from '@/components/platform/settings-tabs';
import { RegistryScopeAccess } from '@/components/platform/registry-scope-access';

/**
 * The applications.
 *
 * The one-time thing, revisited: what this platform has, and whether it is
 * healthy. It is not in the top bar — it is a setting.
 *
 * Three of them are the console's own capabilities — the deployment
 * engine, the mail and the registry. They have no console of their own:
 * they live inside every project, and the screen says where they are.
 */

const IN_THE_CONSOLE = ['deployment', 'email', 'package-manager'];

const CARD =
  'rounded-lg border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-zinc-900/40';
export const metadata = { title: 'Applications · Settings' };

export default async function ApplicationsSettingsPage() {
  const [apps, scopes] = await Promise.all([
    applications().catch(() => null),
    registryScopes().catch(() => []),
  ]);

  return (
      <div className="mx-auto max-w-7xl space-y-6 px-6 py-8 lg:px-10">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
            Settings
          </h1>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
            What this platform has, and whether it is healthy.
          </p>
        </div>

        <SettingsTabs />

      {!apps ? (
        <div className={CARD}>
          <ErrorState
            title="The platform did not answer"
            message="The applications could not be loaded. The platform may be restarting — try again in a moment."
          />
        </div>
      ) : apps.length === 0 ? (
        <div className={CARD}>
          <EmptyState
            title="No applications"
            body="The platform reports none."
          />
        </div>
      ) : (
        <section className={CARD}>
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            Installed and installable
          </h2>
          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
            {apps.map((app) => (
              <div key={app.id} className="rounded-md border border-zinc-200 p-4 dark:border-zinc-800">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-sm font-medium text-text">
                    {app.title}
                  </span>
                  <Badge tone={app.installed ? 'success' : 'neutral'}>
                    {app.installed ? 'Installed' : 'Not installed'}
                  </Badge>
                </div>
                <p className="mt-1.5 text-xs leading-relaxed text-text-muted">
                  {app.summary}
                </p>
                <div className="mt-3 flex flex-wrap items-center gap-3">
                  {IN_THE_CONSOLE.includes(app.id) ? (
                    <>
                      <Link
                        href="/projects"
                        className="text-xs text-accent hover:underline"
                      >
                        It is in every project
                      </Link>
                      {app.url ? (
                        <a
                          href={app.url}
                          className="text-xs text-text-dim hover:text-text"
                        >
                          Read about it
                        </a>
                      ) : null}
                    </>
                  ) : app.url ? (
                    <a
                      href={app.url}
                      target="_blank"
                      rel="noreferrer"
                      className="text-xs text-accent hover:underline"
                    >
                      Open the console
                    </a>
                  ) : app.installed ? (
                    <span className="text-xs text-text-dim">
                      No console — health only
                    </span>
                  ) : null}
                  {app.requires.length > 0 ? (
                    <span className="text-xs text-text-dim">
                      Needs {app.requires.join(', ')}
                    </span>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      <div className={CARD}>
        <RegistryScopeAccess scopes={scopes} />
      </div>
    </div>
  );
}
