'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

/**
 * The settings' own navigation, in the new design.
 *
 * One screen, six surfaces: the operator's account, the applications, the
 * registry, the credentials, the keys, and the integrations. Each tab is a
 * real address, so a screen can be linked to — the tab switch just takes
 * the address. The last one is where the CLI lives: the details it is
 * configured with, and the access tokens that act as the person.
 */
const TABS = [
  { href: '/settings', label: 'Account' },
  { href: '/settings/applications', label: 'Applications' },
  { href: '/settings/registry', label: 'Registry' },
  { href: '/settings/credentials', label: 'Credentials' },
  { href: '/settings/api-keys', label: 'API keys' },
  { href: '/settings/integrations', label: 'Integrations' },
];

export function SettingsTabs() {
  const pathname = usePathname();

  return (
    <div className="flex flex-wrap items-center gap-1 rounded-lg border border-zinc-200 bg-zinc-100 p-1 dark:border-zinc-800 dark:bg-zinc-900">
      {TABS.map((tab) => {
        const active =
          tab.href === '/settings'
            ? pathname === '/settings'
            : pathname.startsWith(tab.href);
        return (
          <Link
            key={tab.href}
            href={tab.href}
            aria-current={active ? 'page' : undefined}
            className={`whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
              active
                ? 'bg-white text-zinc-900 shadow-xs dark:bg-zinc-800 dark:text-zinc-100'
                : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
            }`}
          >
            {tab.label}
          </Link>
        );
      })}
    </div>
  );
}
