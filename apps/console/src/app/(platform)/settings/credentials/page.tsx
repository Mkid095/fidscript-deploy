import { redirect } from 'next/navigation';

import { getPlatformCredentials, sessionUser } from '@/lib/api/platform';

import { SettingsTabs } from '@/components/platform/settings-tabs';
import { CredentialsPanel } from '@/components/platform/credentials-panel';

export const metadata = { title: 'Credentials' };

/**
 * The applications' credentials.
 *
 * One email, one password — as a **decision**, not a fact the operator
 * discovers by trying to sign in. This screen says what each application
 * answers with right now, checks a candidate password against every one of
 * them live, and applies the platform's identity where an application takes
 * it from the platform.
 */
export default async function CredentialsPage() {
  const user = await sessionUser();
  if (!user) redirect('/login?next=/settings/credentials');

  const credentials = await getPlatformCredentials().catch(() => null);

  return (
      <div className="mx-auto max-w-7xl space-y-6 px-6 py-8 lg:px-10">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
            Settings
          </h1>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
            The email and password the applications the platform runs answer with.
          </p>
        </div>

        <SettingsTabs />

      <section className="rounded-lg border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-zinc-900/40">
        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">One email, one password</h2>
        <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">The identity of the platform, and the applications that answer to it.</p>
        {credentials ? (
          <CredentialsPanel
            platformEmail={credentials.platformEmail ?? user.email}
            applications={credentials.applications}
          />
        ) : (
          <p className="mt-4 text-sm text-zinc-500 dark:text-zinc-400">
            The credentials could not be read. Is the platform API answering?
          </p>
        )}
      </section>
    </div>
  );
}
