'use client';

import { useSearchParams } from 'next/navigation';
import { useRouter } from 'next/navigation';

export type DeploymentsTab = 'deployment' | 'settings' | 'env' | 'traffic';

const TABS: Array<{ id: DeploymentsTab; label: string }> = [
  { id: 'deployment', label: 'Deployment' },
  { id: 'settings', label: 'Settings' },
  { id: 'env', label: 'Environment variables' },
  { id: 'traffic', label: 'Traffic & Logs' },
];

/**
 * The deployments page's tab bar.
 *
 * The tab is the page's `tab` query parameter, so a tab is deep-linkable and
 * the back button behaves. The page — a server component — reads the same
 * parameter and renders the tab's panel; the bar only moves the address.
 */
export function DeploymentsTabs() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const raw = searchParams.get('tab');
  const active: DeploymentsTab =
    raw === 'settings' || raw === 'env' ? raw : 'deployment';

  const select = (id: DeploymentsTab) => {
    const params = new URLSearchParams(searchParams.toString());
    if (id === 'deployment') params.delete('tab');
    else params.set('tab', id);
    const query = params.toString();
    // A full address, so the replace is unambiguous: the query-less tab is
    // the page itself; the others carry the tab.
    router.replace(query ? `${window.location.pathname}?${query}` : window.location.pathname, {
      scroll: false,
    });
  };

  return (
    <div
      role="tablist"
      aria-label="Deployments"
      className="flex w-fit items-center gap-1 rounded-lg border border-zinc-200 bg-zinc-100 p-0.5 dark:border-zinc-800 dark:bg-zinc-900"
    >
      {TABS.map((entry) => (
        <button
          key={entry.id}
          type="button"
          role="tab"
          aria-selected={active === entry.id}
          onClick={() => select(entry.id)}
          className={`rounded-md whitespace-nowrap px-3 py-1.5 text-xs font-medium transition-colors ${
            active === entry.id
              ? 'bg-white text-zinc-900 dark:bg-zinc-800 dark:text-zinc-100'
              : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
          }`}
        >
          {entry.label}
        </button>
      ))}
    </div>
  );
}
