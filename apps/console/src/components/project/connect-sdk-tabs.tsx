'use client';

import { useState } from 'react';

import { CopyButton } from '@/components/design/ui';

const TABS = [
  { id: 'vite', label: 'Vite / React' },
  { id: 'nextjs', label: 'Next.js' },
  { id: 'node', label: 'Node Admin' },
] as const;

type TabId = (typeof TABS)[number]['id'];

/**
 * The SDK initialization, per runtime.
 *
 * The snippets are the same names the Instant SDK reads; the tabs only
 * choose which runtime's way of saying it. The copy button carries the
 * snippet that is showing.
 */
export function ConnectSdkTabs({
  snippets,
}: {
  snippets: Record<TabId, string>;
}) {
  const [tab, setTab] = useState<TabId>('vite');

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-4 px-6 py-4 border-b border-zinc-200 dark:border-zinc-800/80">
        <div>
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            SDK initialization
          </h2>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            Choose your runtime to copy the client snippet.
          </p>
        </div>

        <div className="flex items-center gap-1 p-0.5 rounded-lg bg-zinc-100 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800">
          {TABS.map((entry) => (
            <button
              key={entry.id}
              type="button"
              onClick={() => setTab(entry.id)}
              className={`px-2.5 py-1 text-xs font-medium rounded-md whitespace-nowrap transition-colors ${
                tab === entry.id
                  ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100'
                  : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
              }`}
            >
              {entry.label}
            </button>
          ))}
        </div>
      </div>

      <pre className="p-5 bg-zinc-950 text-zinc-200 text-xs font-mono leading-relaxed overflow-x-auto">
        {snippets[tab]}
      </pre>
      <div className="px-6 py-4 border-t border-zinc-200 dark:border-zinc-800/80">
        <CopyButton value={snippets[tab]} label="Copy snippet" />
      </div>
    </>
  );
}
