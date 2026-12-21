import { getPublishedPackages, getRegistryFetchUrl, getRegistryPackage, type RegistryPackage } from '@/lib/api/packages';
import { getRegistryUrl } from '@/lib/api/packages';
import { registryScopes } from '@/lib/api/registry';
import { RegistryLinkCard } from '@/components/platform/registry-link-card';
import { RegistryPackagesBrowser } from '@/components/platform/registry-packages-browser';
import { RegistryScopeAccess } from '@/components/platform/registry-scope-access';
import { SettingsTabs } from '@/components/platform/settings-tabs';

export const metadata = { title: 'Registry · Settings' };

/**
 * The package registry — its own screen, the way every other capability
 * has one.
 *
 * The registry's backend is the platform's npm registry; this screen is
 * the FIDScript face of it: the packages it stores, the scopes and who may
 * read them, the account that publishes to it, and the address a person's
 * terminal is pointed at. A package's details (versions, tags, readme)
 * are read from the registry when one is chosen.
 */
export default async function RegistrySettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ pkg?: string }>;
}) {
  const { pkg } = await searchParams;

  const [fetchUrl, publicUrl] = await Promise.all([
    getRegistryFetchUrl().catch(() => null),
    getRegistryUrl().catch(() => null),
  ]);

  const catalogue = fetchUrl
    ? await getPublishedPackages(fetchUrl).catch(() => ({ packages: [], reachable: false }))
    : { packages: [] as RegistryPackage[], reachable: false };

  const detail = pkg && fetchUrl ? await getRegistryPackage(fetchUrl, pkg).catch(() => null) : null;

  const scopes = await registryScopes().catch(() => []);

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-6 py-8 lg:px-10">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
          Settings
        </h1>
        <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
          The package registry: what it holds, who may read it, and the
          account that publishes to it.
        </p>
      </div>

      <SettingsTabs />

      <RegistryLinkCard registryUrl={publicUrl} />

      {detail ? (
        <section className="rounded-lg border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-zinc-900/40">
          <h2 className="font-mono text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            {detail.name}
          </h2>
          {detail.description ? (
            <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">{detail.description}</p>
          ) : null}
          <div className="mt-4 flex flex-wrap gap-2">
            {Object.entries(detail.tags).map(([tag, version]) => (
              <span
                key={tag}
                className={`rounded-md px-2 py-1 font-mono text-[11px] ${
                  tag === 'latest'
                    ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
                    : 'bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300'
                }`}
              >
                {tag}: {version}
              </span>
            ))}
          </div>
          <p className="mt-4 text-xs text-zinc-500 dark:text-zinc-400">
            {detail.versions.length} published version
            {detail.versions.length === 1 ? '' : 's'}
          </p>
          {publicUrl ? (
            <p className="mt-3 rounded-md bg-zinc-100 px-3 py-2 font-mono text-[11px] text-zinc-600 dark:bg-zinc-800/60 dark:text-zinc-300">
              npm install {detail.name} --registry={publicUrl}
            </p>
          ) : null}
        </section>
      ) : null}

      {catalogue.reachable ? (
        <RegistryPackagesBrowser packages={catalogue.packages} />
      ) : (
        <section className="rounded-lg border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-zinc-900/40">
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            The registry&apos;s packages
          </h2>
          <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
            The registry could not be read this round. The catalogue is
            refreshed on its own; the page shows it again when the answer
            arrives.
          </p>
        </section>
      )}

      <RegistryScopeAccess scopes={scopes} />

      {publicUrl ? (
        <section className="rounded-lg border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-zinc-900/40">
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            The address a terminal uses
          </h2>
          <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
            What a plain npm install is pointed at, and where the registry
            token comes from.
          </p>
          <div className="mt-4 space-y-2">
            <p className="rounded-md bg-zinc-100 px-3 py-2 font-mono text-[11px] text-zinc-700 dark:bg-zinc-800/60 dark:text-zinc-300">
              npm config set @fidscript-deploy:registry {publicUrl}
            </p>
            <p className="rounded-md bg-zinc-100 px-3 py-2 font-mono text-[11px] text-zinc-700 dark:bg-zinc-800/60 dark:text-zinc-300">
              fidscript registry link <span className="text-zinc-400"># mints the token; the CLI stores it</span>
            </p>
            <p className="text-[11px] text-zinc-400">
              The token page lives at {publicUrl}/-/static/token; the CLI
              and the platform keep it out of the terminal&apos;s shell.
            </p>
          </div>
        </section>
      ) : null}
    </div>
  );
}
