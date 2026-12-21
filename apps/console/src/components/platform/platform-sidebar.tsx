'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  Box,
  FolderKanban,
  Layers,
  Moon,
  Plug,
  Settings,
  Sun,
} from 'lucide-react';

import { AccountMenu } from './account-menu';

/**
 * The platform's own navigation, in the new design.
 *
 * A column on the left — the mark, one group, and the operator at the
 * bottom. The active item gets the orange left edge and the orange icon;
 * everything else is quiet.
 */
/**
 * The menu. "Integrations" sits above Settings on purpose: the CLI and the
 * API tokens live there, and the screen that configures them is the one a
 * person comes for — Settings is where the accounts below it are kept.
 */
const SECTIONS = [
  { href: '/overview', label: 'Overview', icon: Layers },
  { href: '/projects', label: 'Projects', icon: FolderKanban },
  { href: '/system', label: 'System', icon: Box },
  { href: '/settings/integrations', label: 'Integrations', icon: Plug },
  { href: '/settings', label: 'Settings', icon: Settings },
] as const;

/**
 * The theme toggle, drawn as the design draws it: a quiet full-width row.
 * Same mechanism as the top bars: the <html> class plus the cookie the
 * root layout reads.
 */
function SurfaceToggle() {
  return (
    <button
      type="button"
      onClick={() => {
        const next = !document.documentElement.classList.contains('dark');
        document.documentElement.classList.toggle('dark', next);
        document.cookie = `fidscript_theme=${next ? 'dark' : 'light'}; path=/; max-age=31536000; samesite=lax`;
      }}
      className="flex w-full items-center justify-between rounded-md px-3 py-1.5 text-xs text-zinc-600 transition-colors hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-900"
    >
      <span>Dark surface</span>
      <Sun className="h-3.5 w-3.5 hidden dark:block" />
      <Moon className="h-3.5 w-3.5 dark:hidden" />
    </button>
  );
}

export function PlatformSidebar({
  name,
  email,
}: {
  name: string | null;
  email: string;
}) {
  const pathname = usePathname();

  return (
    <aside className="flex h-full w-60 flex-shrink-0 flex-col justify-between border-r border-zinc-200 bg-white dark:border-zinc-800/80 dark:bg-zinc-950">
      <div>
        {/* The head: what this is. */}
        <div className="flex h-14 items-center gap-2.5 border-b border-zinc-200 px-5 dark:border-zinc-800/80">
          <div className="flex h-7 w-7 items-center justify-center rounded-md bg-orange-500 font-mono text-xs font-bold text-white shadow-xs">
            FS
          </div>
          <span className="text-sm font-semibold tracking-wider text-zinc-900 uppercase dark:text-zinc-100">
            Fidscript
          </span>
        </div>

        {/* The menu. */}
        <div className="px-3 py-5">
          <div className="mb-2 px-3 text-[11px] font-medium tracking-wider text-zinc-400 uppercase dark:text-zinc-500">
            Platform
          </div>
          <nav aria-label="Platform" className="space-y-1">
            {SECTIONS.map((section) => {
              const Icon = section.icon;
              // The specific entry wins over its parent: on
              // /settings/integrations the "Integrations" row is the active
              // one, not "Settings" too.
              const active =
                (pathname === section.href ||
                  pathname.startsWith(`${section.href}/`)) &&
                !SECTIONS.some(
                  (other) =>
                    other.href !== section.href &&
                    (pathname === other.href ||
                      pathname.startsWith(`${other.href}/`)),
                );
              return (
                <Link
                  key={section.href}
                  href={section.href}
                  aria-current={active ? 'page' : undefined}
                  className={`flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-sm font-medium transition-colors ${
                    active
                      ? 'rounded-l-none border-l-2 border-orange-500 bg-zinc-100 text-zinc-900 dark:bg-zinc-900 dark:text-zinc-100'
                      : 'text-zinc-600 hover:bg-zinc-100/70 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-900/50 dark:hover:text-zinc-100'
                  }`}
                >
                  <Icon
                    className={`h-4 w-4 ${active ? 'text-orange-500' : 'text-zinc-400'}`}
                  />
                  <span>{section.label}</span>
                </Link>
              );
            })}
          </nav>
        </div>
      </div>

      {/* The foot: who is here. */}
      <div className="relative space-y-3 border-t border-zinc-200 p-4 dark:border-zinc-800/80">
        <SurfaceToggle />
        <AccountMenu name={name} email={email} />
      </div>
    </aside>
  );
}
