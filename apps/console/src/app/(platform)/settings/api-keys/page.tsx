import {
  apiKeys,
  scopeCatalogue,
  registryStatus,
  type RegistryStatus,
} from '@/lib/api/platform';
import { ErrorState } from '@/components/ui/feedback';
import { SettingsTabs } from '@/components/platform/settings-tabs';
import { ApiKeysPanel } from '@/components/platform/api-keys-panel';

/**
 * The platform's API keys.
 *
 * A key is a credential, so it lives in the settings and not in a menu
 * somebody reaches for every day.
 */
export const metadata = { title: 'API keys · Settings' };

export default async function ApiKeysSettingsPage() {
  const [keys, scopes, registry] = await Promise.all([
    apiKeys().catch(() => null),
    scopeCatalogue().catch(() => [] as string[]),
    registryStatus().catch(() => ({ linked: false }) as RegistryStatus),
  ]);

  return (
      <div className="mx-auto max-w-7xl space-y-6 px-6 py-8 lg:px-10">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
            Settings
          </h1>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
            The keys that act as you, and the agent connections.
          </p>
        </div>

        <SettingsTabs />

      <section className="rounded-lg border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-zinc-900/40">
        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Your keys</h2>
        <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">A key acts as you — from a script, from the command line, or from an agent.</p>
        {!keys ? (
          <ErrorState
            title="The platform did not answer"
            message="The keys could not be loaded. The platform may be restarting — try again in a moment."
          />
        ) : (
          <ApiKeysPanel
            keys={keys}
            scopes={scopes}
            registry={registry}
          />
        )}
      </section>
    </div>
  );
}
