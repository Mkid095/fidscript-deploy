import Link from 'next/link';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';

import { getInstantConfig, getProject } from '@/lib/api/project';
import {
  getPackageLatestVersion,
  PLATFORM_CLI_PACKAGE,
  MCP_SERVER_PACKAGE,
} from '@/lib/api/registry-versions';
import { PackageVersionBadge } from '@/components/platform/package-version-badge';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/feedback';
import { CopyButton } from '@/components/design/ui';
import { ConnectSdkTabs } from '@/components/project/connect-sdk-tabs';

export const metadata = { title: 'Connect' };

/**
 * Connecting an application to this project.
 *
 * What is here is what the API actually hands out: the app's id, the
 * environment the application needs, the commands that do the same thing
 * from a terminal, and the MCP configuration for an agent. Where the
 * configuration does not exist yet, the screen says so — it does not
 * invent an address.
 */
export default async function ProjectConnectPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;

  const project = await getProject(projectId).catch(() => null);
  if (!project) redirect('/projects');

  const config = await getInstantConfig(project.id);
  const base = `/projects/${project.slug}`;

  // The MCP client's FIDSCRIPT_API_URL is this dashboard's own origin —
  // that is where this deployment's API answers — not a guessed hostname.
  const host = (await headers()).get('host') ?? '';
  const apiUrl = host ? `https://${host}` : 'https://fidscript.com';

  // The live `latest` for the two platform packages, read at render time: the
  // install/config lines and their version stay true together (null when the
  // registry cannot be reached, never a baked-in constant).
  const [cliVersion, mcpVersion] = await Promise.all([
    getPackageLatestVersion(PLATFORM_CLI_PACKAGE).catch(() => null),
    getPackageLatestVersion(MCP_SERVER_PACKAGE).catch(() => null),
  ]);

  const wsUri = config
    ? `${config.apiHost.replace(/^http/, 'ws')}/runtime/session`
    : null;

  const environment = config
    ? [
        `INSTANT_APP_ID=${config.appId}`,
        `INSTANT_API_URI=${config.apiHost}`,
        `INSTANT_WS_URI=${wsUri}`,
        `INSTANT_STORAGE_URI=${config.apiHost}`,
        `INSTANT_DASH_URI=${config.dashboardUrl}`,
      ].join('\n')
    : null;

  const cli = `npx --registry=https://registry.fidscript.com @fidscript-deploy/cli instant config -p ${project.id}`;

  const mcp = JSON.stringify(
    {
      mcpServers: {
        fidscript: {
          command: 'npx',
          args: ['--registry', 'https://registry.fidscript.com', '-y', '@fidscript-deploy/mcp-server'],
          env: {
            FIDSCRIPT_API_KEY: '<your API key>',
            FIDSCRIPT_API_URL: apiUrl,
          },
        },
      },
    },
    null,
    2,
  );

  // The sending API, as it is actually called: this deployment's own origin
  // (the API answers next to the dashboard), the project's id, and a
  // sending key from the project's email screen.
  const curlEmail = [
    `curl ${apiUrl}/api/v1/projects/${project.id}/email/emails \\`,
    '  -H "Content-Type: application/json" \\',
    '  -H "X-API-Key: ek_YOUR_SENDING_KEY" \\',
    '  -d \'{"to": ["user@example.com"], "from": "support@yourdomain.com",',
    '    "subject": "Your reset link", "html": "<h1>Reset link</h1>"}\'',
  ].join('\n');

  const snippets = config
    ? {
        vite: `import { init } from '@instantdb/web';

export const db = init({
  appId: '${config.appId}',
  apiURI: '${config.apiHost}',
  websocketURI: '${wsUri}',
});`,
        nextjs: `import { init } from '@instantdb/web';

export const db = init({
  appId: process.env.NEXT_PUBLIC_INSTANT_APP_ID!,
  apiURI: '${config.apiHost}',
  websocketURI: '${wsUri}',
});`,
        node: `import { init } from '@instantdb/admin';

export const adminDb = init({
  appId: '${config.appId}',
  adminToken: process.env.INSTANT_ADMIN_TOKEN!,
  apiURI: '${config.apiHost}',
});`,
      }
    : null;

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-6 py-8 lg:px-10">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
          Connect an application
        </h1>
        <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
          What an application needs to talk to {project.name}.
        </p>
      </div>

      {!config ? (
        <section className="rounded-lg border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-zinc-900/40">
          <EmptyState
            title="There is nothing to connect to yet"
            body="This project has no application backend. Give it one — the details appear here the moment it exists."
            action={
              <Link href={`${base}/backend`}>
                <Button variant="secondary" size="sm">
                  Open the backend screen
                </Button>
              </Link>
            }
          />
        </section>
      ) : (
        <>
          {/* The environment */}
          <section className="overflow-hidden rounded-lg border border-zinc-200 bg-white dark:border-zinc-800/80 dark:bg-zinc-900/40">
            <div className="flex items-center justify-between gap-4 border-b border-zinc-200 px-6 py-4 dark:border-zinc-800/80">
              <div>
                <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  The environment
                </h2>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  Add these to the application. They are the same names the
                  Instant SDK reads.
                </p>
              </div>
              <CopyButton value={environment!} label="Copy .env" />
            </div>
            <pre className="overflow-x-auto bg-zinc-950 p-5 font-mono text-xs leading-relaxed text-zinc-200">
              {environment}
            </pre>
          </section>

          {/* The SDK initialization, per runtime */}
          <section className="overflow-hidden rounded-lg border border-zinc-200 bg-white dark:border-zinc-800/80 dark:bg-zinc-900/40">
            <ConnectSdkTabs snippets={snippets!} />
          </section>
        </>
      )}

      {/* From a terminal */}
      <section className="overflow-hidden rounded-lg border border-zinc-200 bg-white dark:border-zinc-800/80 dark:bg-zinc-900/40">
        <div className="flex items-center justify-between gap-4 border-b border-zinc-200 px-6 py-4 dark:border-zinc-800/80">
          <div>
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              From a terminal
            </h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              The CLI reads the same configuration.
            </p>
          </div>
          <CopyButton value={cli} label="Copy command" />
        </div>
        <pre className="overflow-x-auto bg-zinc-950 p-5 font-mono text-xs text-zinc-200">
          {cli}
        </pre>
        <div className="px-5 py-3">
          <PackageVersionBadge name={PLATFORM_CLI_PACKAGE} version={cliVersion} />
        </div>
      </section>

      {/* Sending mail from the project's own domain, by API — the Resend-shaped call */}
      <section className="overflow-hidden rounded-lg border border-zinc-200 bg-white dark:border-zinc-800/80 dark:bg-zinc-900/40">
        <div className="flex items-center justify-between gap-4 border-b border-zinc-200 px-6 py-4 dark:border-zinc-800">
          <div>
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Send mail from your domain
            </h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              The sending API, Resend-shaped: a sending key (from the project&apos;s email
              screen) reaches one endpoint, and the mail goes out on the project&apos;s own
              domain with your own HTML and inline CSS. No webmail involved.
            </p>
          </div>
          <CopyButton value={curlEmail} label="Copy request" />
        </div>
        <pre className="overflow-x-auto bg-zinc-950 p-5 font-mono text-xs leading-relaxed text-zinc-200">
          {curlEmail}
        </pre>
        <p className="border-t border-amber-500/30 bg-amber-500/5 px-6 py-3 text-xs text-amber-700 dark:border-amber-500/20 dark:text-amber-400">
          Delivery notice: emails from a fresh domain may land in your users&apos; spam
          folder at first. In your application&apos;s copy, tell them to check their spam
          folder and mark the message &ldquo;Not spam&rdquo; — that is what trains delivery
          to move into the inbox.
        </p>
      </section>

      {/* From an agent */}
      <section className="overflow-hidden rounded-lg border border-zinc-200 bg-white dark:border-zinc-800/80 dark:bg-zinc-900/40">
        <div className="flex items-center justify-between gap-4 border-b border-zinc-200 px-6 py-4 dark:border-zinc-800/80">
          <div>
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              From an agent
            </h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              The MCP server, with a key that is allowed to act on your behalf.
            </p>
          </div>
          <CopyButton value={mcp} label="Copy MCP config" />
        </div>
        <pre className="overflow-x-auto bg-zinc-950 p-5 font-mono text-xs leading-relaxed text-zinc-200">
          {mcp}
        </pre>
        <div className="px-5 py-3">
          <PackageVersionBadge name={MCP_SERVER_PACKAGE} version={mcpVersion} />
        </div>
      </section>
    </div>
  );
}
