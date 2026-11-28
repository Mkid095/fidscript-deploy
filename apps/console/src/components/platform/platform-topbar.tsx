'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { ChevronRight } from 'lucide-react';

import { NewProjectDialog } from './new-project-dialog';

/**
 * The platform's top bar, in the new design.
 *
 * Three zones: the breadcrumb that says where this screen sits —
 * Platform, then the level — and the action the screen offers. The
 * "New project" button is on the two screens that make sense for it:
 * the overview and the projects list.
 */
const VIEWS: { match: string; label: string }[] = [
  { match: '/overview', label: 'Overview' },
  { match: '/projects', label: 'Projects' },
  { match: '/system', label: 'System' },
  { match: '/settings', label: 'Settings' },
];

export function PlatformTopBar() {
  const pathname = usePathname();
  const view =
    VIEWS.find((v) => pathname === v.match || pathname.startsWith(`${v.match}/`)) ??
    VIEWS[0];
  const offersNewProject =
    pathname === '/overview' || pathname.startsWith('/projects');

  return (
    <header className="flex h-14 shrink-0 items-center justify-between gap-4 border-b border-zinc-200 bg-white/80 px-6 backdrop-blur-xs dark:border-zinc-800/80 dark:bg-zinc-950/80 lg:px-10">
      <div className="flex min-w-0 items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
        <Link
          href="/overview"
          className="hover:text-zinc-900 dark:hover:text-zinc-100"
        >
          Platform
        </Link>
        <ChevronRight className="h-3.5 w-3.5 shrink-0" />
        <span className="truncate font-medium text-zinc-900 dark:text-zinc-100">
          {view.label}
        </span>
      </div>

      {offersNewProject ? <NewProjectDialog /> : null}
    </header>
  );
}
