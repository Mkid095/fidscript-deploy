'use client';

import { useState } from 'react';

import { Badge } from '@/components/ui/feedback';
import { PackageVersionBadge } from '@/components/platform/package-version-badge';
import type { ApiKey } from '@/lib/api/types';

const MCP_PACKAGE = '@fidscript-deploy/mcp-server';
const REGISTRY_URL = 'https://registry.fidscript.com';

/**
 * The MCP server's setup, in one card.
 *
 * The MCP server is a stdio process an agent starts with a key and this
 * platform's API address. Everything a machine needs — the install line,
 * the client configuration, and which of the keys below is ready for it —
 * lives here, and the values are the platform's own: the API address is
 * the one this dashboard answers on, the install comes from the platform
 * registry (the public npm copy lags it).
 */
export function McpAccessCard({
  apiUrl,
  keys,
  mcpVersion,
}: {
  apiUrl: string;
  keys: ApiKey[];
  /** The registry's current `latest` for the MCP server, or null. */
  mcpVersion?: string | null;
}) {
  const mcpKeys = keys.filter((k) => k.mcpEnabled);
  const keyLine = mcpKeys.length > 0 ? mcpKeys.map((k) => k.name).join(', ') : 'a key with MCP on';

  const clientConfig = JSON.stringify(
    {
      mcpServers: {
        fidscript: {
          command: 'fidscript-mcp',
          env: {
            FIDSCRIPT_API_KEY: '<your API key — one from above, with MCP on>',
            FIDSCRIPT_API_URL: apiUrl,
          },
        },
      },
    },
    null,
    2,
  );

  return (
    <div className="space-y-3">
      <CardShell
        title="MCP server"
        subtitle={`An agent gets the platform as tools — ${keyLine} ${mcpKeys.length === 1 ? 'is' : 'are'} ready for it.`}
      >
        <ol className="space-y-2.5 text-xs text-zinc-600 dark:text-zinc-400">
          <li className="space-y-1">
            <p>
              <span className="text-zinc-400 dark:text-zinc-500">1</span> Install it, from the platform
              registry
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <CodeRow value={`npm i -g ${MCP_PACKAGE} --registry ${REGISTRY_URL}`} />
              <PackageVersionBadge name={MCP_PACKAGE} version={mcpVersion ?? null} />
            </div>
          </li>
          <li className="space-y-1">
            <p>
              <span className="text-zinc-400 dark:text-zinc-500">2</span> Make a key above with{' '}
              <em>Usable with the MCP server</em> checked, and note which scopes it carries — a key with
              no scopes reaches every tool, a scoped one only the tools its scopes cover.
            </p>
          </li>
          <li className="space-y-1">
            <p>
              <span className="text-zinc-400 dark:text-zinc-500">3</span> Point the agent at it. This is
              the client configuration — Claude Desktop, Cursor, any MCP client:
            </p>
            <pre className="overflow-x-auto rounded-md bg-zinc-950 p-3 font-mono text-[11px] leading-relaxed text-zinc-200">
              {clientConfig}
            </pre>
            <CodeRow value={clientConfig} copyOnly />
          </li>
        </ol>

        <p className="text-[11px] leading-snug text-zinc-400 dark:text-zinc-500">
          The tools span the platform: projects, deployments, functions, databases, storage, queues,
          cron, email, domains, environment, realtime, monitoring, logs, AI, marketplace and registry.
          Every tool call is checked against the key&apos;s scopes before it runs.
        </p>
      </CardShell>
    </div>
  );
}

function CardShell({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle: string;
  children: React.ReactNode;
}) {
  return (
    <div className="rounded-md border border-zinc-200 bg-zinc-50 p-4 dark:border-zinc-800 dark:bg-zinc-950/40">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">{title}</p>
        <Badge tone="info">agents</Badge>
      </div>
      <p className="mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-500">{subtitle}</p>
      <div className="mt-3">{children}</div>
    </div>
  );
}

function CodeRow({ value, copyOnly }: { value: string; copyOnly?: boolean }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard unavailable — the value stays readable, nothing is lost.
    }
  };
  return (
    <div className="flex items-center gap-2">
      {!copyOnly ? (
        <code className="rounded bg-zinc-200/70 px-1.5 py-0.5 font-mono text-[11px] text-zinc-800 dark:bg-zinc-800 dark:text-zinc-200">
          {value}
        </code>
      ) : null}
      <button
        type="button"
        onClick={copy}
        className="text-[11px] text-zinc-400 transition hover:text-zinc-700 dark:hover:text-zinc-200"
        aria-label={`Copy ${value}`}
      >
        {copied ? 'copied ✓' : 'copy'}
      </button>
    </div>
  );
}
