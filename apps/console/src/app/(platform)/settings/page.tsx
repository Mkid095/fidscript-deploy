import { mfaStatus, sessions, sessionUser } from '@/lib/api/platform';
import { DefinitionRow } from '@/components/ui/input';
import { SettingsTabs } from '@/components/platform/settings-tabs';
import { AccountNameForm } from '@/components/platform/account-name-form';
import { MfaPanel } from '@/components/platform/mfa-panel';
import { SessionList } from '@/components/platform/session-list';

/**
 * Platform settings — the account, in the new design.
 *
 * The five surfaces of the settings sit on one row of tabs; this tab is
 * who the operator is, where the account is signed in, and the second
 * factor.
 */
export const metadata = { title: 'Settings' };

const CARD =
  'rounded-lg border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-zinc-900/40';

export default async function SettingsPage() {
  const [user, mfa, open] = await Promise.all([
    sessionUser(),
    mfaStatus().catch(() => null),
    sessions().catch(() => []),
  ]);

  const shown = open.slice(0, 4);
  const rest = open.length - shown.length;

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-6 py-8 lg:px-10">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
          Settings
        </h1>
        <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
          The operator&rsquo;s own surfaces: the account, the applications,
          the credentials, the keys, and the integrations.
        </p>
      </div>

      <SettingsTabs />

      <section className={CARD}>
        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          Account
        </h2>
        <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
          Who you are on this platform.
        </p>
        <dl className="mt-4 divide-y divide-zinc-200 dark:divide-zinc-800/80">
          <DefinitionRow term="Email">{user?.email ?? '—'}</DefinitionRow>
          <DefinitionRow term="Role">{user?.role ?? '—'}</DefinitionRow>
        </dl>
        <div className="mt-4">
          <AccountNameForm name={user?.name ?? null} />
        </div>
      </section>

      <section className={CARD}>
        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          Two-factor
        </h2>
        <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
          A code from your authenticator app, as well as your password.
        </p>
        <div className="mt-4">
          <MfaPanel
            enabled={mfa?.enabled ?? false}
            recoveryCodesRemaining={mfa?.recoveryCodesRemaining ?? 0}
          />
        </div>
      </section>

      <section className={CARD}>
        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          Sessions
        </h2>
        <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
          Where this account is signed in
          {open.length ? ` — ${open.length} open` : ''}.
        </p>
        <div className="mt-4">
          <SessionList sessions={shown} />
        </div>
        {rest > 0 ? (
          <p className="mt-3 text-xs text-zinc-500 dark:text-zinc-400">
            {rest} more, older — end the newest first; each has its own
            control on this list.
          </p>
        ) : null}
      </section>
    </div>
  );
}
