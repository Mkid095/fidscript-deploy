import { headers } from 'next/headers';

import Link from 'next/link';

import { getGithubConnection } from '@/lib/api/integrations';
import { listProjects } from '@/lib/api/projects';
import { getDnsConnection } from '@/lib/api/domains';
import {
  apiKeys,
  currentUser,
  registryStatus,
  scopeCatalogue,
  type RegistryStatus,
} from '@/lib/api/platform';
import { Badge, EmptyState, ErrorState } from '@/components/ui/feedback';
import { SettingsTabs } from '@/components/platform/settings-tabs';
import { GithubConnection } from '@/components/platform/github-connection';
import { CliAccessCard } from '@/components/platform/cli-access-card';
import { CliConnectCard } from '@/components/platform/cli-connect-card';
import { McpAccessCard } from '@/components/platform/mcp-access-card';
import { ApiKeysPanel } from '@/components/platform/api-keys-panel';
import { getPlatformPackageVersions } from '@/lib/api/registry-versions';

export const metadata = { title: 'Integrations · Settings' };

/**
 * The integrations the platform holds for you, and the access that acts as
 * you.
 *
 * GitHub is the person's account — it feeds every deployment they make.
 * Cloudflare belongs to a project, because it writes that project's
 * domains. The CLI & API access section is the platform's own front door:
 * the details the fidscript CLI is configured with, and the access tokens
 * that carry a person (or an agent) instead of a password.
 */
export default async function IntegrationsSettingsPage() {
  const [github, projects, user, keys, scopes, registry, versions] = await Promise.all([
    getGithubConnection(),
    listProjects().catch(() => []),
    currentUser().catch(() => null),
    apiKeys().catch(() => null),
    scopeCatalogue().catch(() => [] as string[]),
    registryStatus().catch(() => ({ linked: false }) as RegistryStatus),
    getPlatformPackageVersions().catch(() => ({ cli: null, mcp: null })),
  ]);

  const dns = await Promise.all(
    projects.map(async (project) => ({
      project,
      connection: await getDnsConnection(project.id),
    })),
  );

  // The address the CLI is configured with: the origin this dashboard is
  // served on, because that is where the platform's API answers.
  const host = (await headers()).get('host') ?? '';
  const apiUrl = host ? `https://${host}` : 'https://fidscript.com';

  return (
      <div className="mx-auto max-w-7xl space-y-6 px-6 py-8 lg:px-10">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
            Settings
          </h1>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
            The accounts the platform holds for you — kept privately, and used for you.
          </p>
        </div>

        <SettingsTabs />

      <section className="rounded-lg border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-zinc-900/40">
        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          CLI &amp; API access
        </h2>
        <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
          The details the fidscript CLI is configured with, and the access tokens that act as
          you — from a script, from the command line, or from an agent.
        </p>
        <div className="mt-4 space-y-5">
          <CliAccessCard
            user={user}
            apiUrl={apiUrl}
            registry={registry}
            cliVersion={versions.cli ?? null}
          />

          <CliConnectCard />

          <McpAccessCard
            apiUrl={apiUrl}
            keys={keys ?? []}
            mcpVersion={versions.mcp ?? null}
          />

          <div>
            <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Access tokens</h3>
            <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
              Mint one, copy it the moment it is shown, and hand it to the CLI — a key is
              revocable here, which a password is not.
            </p>
            <div className="mt-3">
              {keys ? (
                <ApiKeysPanel keys={keys} scopes={scopes} registry={registry} />
              ) : (
                <ErrorState
                  title="The platform did not answer"
                  message="The keys could not be loaded. The platform may be restarting — try again in a moment."
                />
              )}
            </div>
          </div>
        </div>
      </section>

      <section className="rounded-lg border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-zinc-900/40">
        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">GitHub</h2>
        <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">Where your code lives, and where the deployments come from.</p>
        <div className="mt-4">
          <GithubConnection
          connected={github.connected}
          username={github.username}
          avatarUrl={github.avatarUrl}
          scopes={github.scopes}
        />
        </div>
      </section>

      <section className="rounded-lg border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-zinc-900/40">
        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Cloudflare</h2>
        <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">The account that holds your domains — one per project, because it writes the records of that project.</p>
        <div className="mt-4">
          {projects.length === 0 ? (
            <EmptyState
              title="No projects yet"
              body="A project's domains are connected from the project itself."
            />
          ) : (
            <ul className="divide-y divide-rail">
              {dns.map((entry) => (
                <li
                  key={entry.project.id}
                  className="flex items-center justify-between gap-4 px-4 py-3"
                >
                  <div className="min-w-0">
                    <p className="truncate text-sm text-text">
                      {entry.project.name}
                    </p>
                    <p className="truncate text-xs text-text-dim">
                      {entry.connection
                        ? entry.connection.email
                          ? `${entry.connection.email} · connected`
                          : 'Connected — the domains are written by the platform'
                        : 'Not connected — the domains are set by hand'}
                    </p>
                  </div>
                  <div className="flex items-center gap-3">
                    {entry.connection ? (
                      <Badge tone="success">connected</Badge>
                    ) : (
                      <Badge tone="neutral">not connected</Badge>
                    )}
                    <Link
                      href={`/projects/${entry.project.slug}/domains`}
                      className="text-xs text-accent hover:underline"
                    >
                      {entry.connection ? 'Open' : 'Connect'}
                    </Link>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
    </div>
  );
}
