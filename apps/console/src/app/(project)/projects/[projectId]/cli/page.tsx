import { headers } from 'next/headers';
import Link from 'next/link';
import { redirect } from 'next/navigation';

import { getProject } from '@/lib/api/project';
import { getPackageLatestVersion, PLATFORM_CLI_PACKAGE } from '@/lib/api/registry-versions';
import { PackageVersionBadge } from '@/components/platform/package-version-badge';
import { Button } from '@/components/ui/button';
import { CopyButton } from '@/components/design/ui';

export const metadata = { title: 'CLI' };

const CLI_PACKAGE = '@fidscript-deploy/cli';
/** Where the current build is published — public npm lags behind it. */
const REGISTRY_URL = 'https://registry.fidscript.com';

/**
 * The terminal's way to this project.
 *
 * The commands the fidscript CLI takes for this project, with this
 * project's own id filled in — copy any of them and it runs. The details
 * are the platform's own: the API address is the one this dashboard
 * answers on, and the project id is the one the platform reports, so
 * nothing here is a guess. The keys that act as the person are minted on
 * the platform's own CLI screen, not duplicated here.
 */
export default async function ProjectCliPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;
  const project = await getProject(projectId).catch(() => null);
  if (!project) redirect('/projects');

  const host = (await headers()).get('host') ?? '';
  const apiUrl = host ? `https://${host}` : 'https://fidscript.com';

  // The live `latest` for the CLI, so the install line and its number stay
  // true together — read at render time, null when the registry cannot be
  // reached (never a baked-in constant).
  const cliVersion = await getPackageLatestVersion(PLATFORM_CLI_PACKAGE).catch(
    () => null,
  );

  const withProject = (command: string) => `${command} -p ${project.id}`;

  const install = `npm i -g ${CLI_PACKAGE} --registry ${REGISTRY_URL}`;
  const configure = `fidscript configure`;
  const login = 'fidscript login';

  const commands: Array<{ group: string; commands: string[] }> = [
    {
      group: 'Deployments',
      commands: [
        withProject('fidscript deployments list'),
        withProject('fidscript deployments get <deploymentId>'),
        withProject('fidscript deployments logs <deploymentId>'),
      ],
    },
    {
      group: 'Mail',
      commands: [
        withProject('fidscript email inbox'),
        withProject('fidscript email send --to someone@example.com --subject "Hello" --text "It works."'),
      ],
    },
    {
      group: 'The rest',
      commands: [
        withProject('fidscript functions list'),
        withProject('fidscript databases list'),
        withProject('fidscript env list'),
        withProject('fidscript cron list'),
        withProject('fidscript domains list'),
        withProject('fidscript logs tail'),
      ],
    },
  ];

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-6 py-8 lg:px-10">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
            The CLI, for {project.name}
          </h1>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
            The commands the terminal takes for this project, with its id
            filled in — copy one and it runs.
          </p>
        </div>
      </div>

      {/* Get the CLI: one install, one sign-in, one configure */}
      <section className="overflow-hidden rounded-lg border border-zinc-200 bg-white dark:border-zinc-800/80 dark:bg-zinc-900/40">
        <div className="flex items-center justify-between gap-4 border-b border-zinc-200 px-6 py-4 dark:border-zinc-800/80">
          <div>
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Get it set
            </h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              The install is once. The sign-in stores a revocable token, and
              the configure points this machine at the platform and names
              this project its current one.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <CopyButton value={install} label="Copy install" />
            <CopyButton value={configure} label="Copy configure" />
          </div>
        </div>
        <div className="space-y-1 p-5">
          {[
            { step: '1', text: 'Install it, from the platform registry — the current build lives there', code: install, version: true },
            {
              step: '2',
              text: `Point this machine at ${apiUrl} and make ${project.name} the current project`,
              code: configure,
              version: false,
            },
            {
              step: '3',
              text: 'Sign in — one login stores a revocable token, links the registry, and points npm at it. Or store a key minted on the platform instead:',
              code: login,
              version: false,
            },
            {
              step: '4',
              text: 'Keep it current — checks the platform registry for a newer build and upgrades in place',
              code: 'fidscript update',
              version: false,
            },
          ].map((row) => (
            <div key={row.step} className="flex flex-wrap items-center gap-3">
              <span className="w-4 font-mono text-xs text-zinc-400">{row.step}</span>
              <span className="flex-1 text-xs text-zinc-600 dark:text-zinc-400">{row.text}</span>
              <span className="inline-flex flex-wrap items-center gap-1.5">
                <code className="rounded bg-zinc-200/70 px-1.5 py-0.5 font-mono text-[11px] text-zinc-800 dark:bg-zinc-800 dark:text-zinc-200">
                  {row.code}
                </code>
                <CopyButton value={row.code} label="copy" />
                {row.version ? (
                  <PackageVersionBadge name={CLI_PACKAGE} version={cliVersion} />
                ) : null}
              </span>
            </div>
          ))}
        </div>
      </section>

      {/* The commands, with this project's own id in them */}
      <section className="overflow-hidden rounded-lg border border-zinc-200 bg-white dark:border-zinc-800/80 dark:bg-zinc-900/40">
        <div className="flex items-center justify-between gap-4 border-b border-zinc-200 px-6 py-4 dark:border-zinc-800/80">
          <div>
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              For this project
            </h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              Every command takes <code className="font-mono">-p</code> the
              project id; these carry it.
            </p>
          </div>
        </div>
        <div className="divide-y divide-zinc-200 dark:divide-zinc-800/80">
          {commands.map((block) => (
            <div key={block.group} className="px-6 py-4">
              <p className="text-xs font-semibold tracking-wider text-zinc-400 uppercase dark:text-zinc-500">
                {block.group}
              </p>
              <div className="mt-2 space-y-1.5">
                {block.commands.map((command) => (
                  <div key={command} className="flex items-center justify-between gap-3">
                    <code className="min-w-0 overflow-x-auto whitespace-nowrap font-mono text-xs text-zinc-700 dark:text-zinc-300">
                      {command}
                    </code>
                    <CopyButton value={command} label="copy" />
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* The key that acts as the person — minted on the platform's side */}
      <section className="overflow-hidden rounded-lg border border-zinc-200 bg-white dark:border-zinc-800/80 dark:bg-zinc-900/40">
        <div className="flex flex-wrap items-center justify-between gap-4 px-6 py-4">
          <div>
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              The key that acts as you
            </h2>
            <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
              A key is revocable, scoped and expires — which a password is
              not. Keys are minted on the platform&rsquo;s own CLI screen,
              one login reaches everything.
            </p>
          </div>
          <Link href="/settings/integrations">
            <Button variant="secondary" size="sm">
              Mint a key
            </Button>
          </Link>
        </div>
      </section>
    </div>
  );
}
