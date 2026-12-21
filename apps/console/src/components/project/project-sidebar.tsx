'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  Activity,
  ChevronDown,
  Database,
  Globe,
  Layers,
  Link2,
  Mail,
  MessageCircle,
  Package,
  Rocket,
  Server,
  Sliders,
  SquareTerminal,
  Terminal,
  Users,
  Zap,
  type LucideIcon,
} from 'lucide-react';

import { groupMenuItems, type MenuItem } from '@/lib/project/menu';
import { browserApi } from '@/lib/api/browser';
import { AccountMenu } from '@/components/platform/account-menu';
import { ThemeToggle } from '@/components/brand/theme-toggle';

/** The apex the platform's deployments answer under. */
const PLATFORM_DOMAIN =
  process.env.NEXT_PUBLIC_PLATFORM_DOMAIN ?? 'fidscript.com';

/** The icon a menu item wears — so the menu reads at a glance. */
const ITEM_ICONS: Record<string, LucideIcon> = {
  overview: Layers,
  members: Users,
  activity: Activity,
  backend: Server,
  connect: Link2,
  deployments: Rocket,
  domains: Globe,
  functions: Zap,
  databases: Database,
  email: Mail,
  whatsapp: MessageCircle,
  packages: Package,
  monitoring: Activity,
  logs: Terminal,
  cli: SquareTerminal,
  settings: Sliders,
};

/** One of the signed-in person's other projects, for the switcher. */
interface SwitcherProject {
  id: string;
  name: string;
  slug: string;
}

/**
 * The project's sidebar, in the new design.
 *
 * The head: the way back to all the projects, and the switcher — the
 * project's name, its state, and the others. The menu: the project's own
 * groups, derived from what it is and what it has. The foot: the domain
 * it answers under, the theme, and the operator.
 */
export function ProjectSidebar({
  projectName,
  projectStatus,
  projectSlug,
  items,
  userEmail,
  userName,
}: {
  projectName: string;
  projectStatus: string;
  /** The project's path segment — the switcher walks from it. */
  projectSlug: string;
  items: MenuItem[];
  /** The operator, for the foot's menu. */
  userEmail: string;
  userName: string | null;
}) {
  const pathname = usePathname();
  const groups = groupMenuItems(items);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [others, setOthers] = useState<SwitcherProject[] | null>(null);

  // The other projects the switcher offers — a real list, read from the
  // platform, and quietly absent when it cannot be read.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const result = await browserApi.get<{
          projects?: SwitcherProject[];
        }>('/projects');
        if (cancelled) return;
        const list = (result.projects ?? []).filter(
          (entry) => entry.slug !== projectSlug,
        );
        setOthers(list.length > 0 ? list : null);
      } catch {
        if (!cancelled) setOthers(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [projectSlug]);

  return (
    <aside className="flex h-full w-full flex-col justify-between border-r border-zinc-200 bg-white dark:border-zinc-800/80 dark:bg-zinc-950">
      {/* The head */}
      <div className="shrink-0 space-y-3 border-b border-zinc-200 p-4 dark:border-zinc-800/80">
        <Link
          href="/projects"
          className="inline-flex items-center gap-1.5 text-xs text-zinc-500 transition-colors hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
        >
          <span aria-hidden>←</span>
          <span>All projects</span>
        </Link>

        <div className="relative">
          <button
            type="button"
            onClick={() => setSwitcherOpen((open) => !open)}
            className="flex w-full items-center justify-between gap-2 rounded-md border border-zinc-200 bg-zinc-50 px-3 py-2 text-left transition-colors hover:border-zinc-300 dark:border-zinc-800 dark:bg-zinc-900/70 dark:hover:border-zinc-700"
          >
            <span className="min-w-0">
              <span className="block truncate text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                {projectName}
              </span>
              <span className="mt-0.5 block font-mono text-[10px] font-semibold tracking-wider text-emerald-600 uppercase dark:text-emerald-400">
                ● {projectStatus.toLowerCase()}
              </span>
            </span>
            {others ? (
              <ChevronDown
                className={`h-3.5 w-3.5 shrink-0 text-zinc-400 transition-transform ${switcherOpen ? 'rotate-180' : ''}`}
                aria-hidden
              />
            ) : null}
          </button>

          {switcherOpen && others ? (
            <div className="absolute inset-x-0 z-30 mt-1.5 rounded-md border border-zinc-200 bg-white py-1 shadow-lg dark:border-zinc-800 dark:bg-zinc-900">
              {others.map((entry) => (
                <Link
                  key={entry.id}
                  href={`/projects/${entry.slug}`}
                  onClick={() => setSwitcherOpen(false)}
                  className={`flex w-full items-center justify-between px-3 py-2 text-left text-xs hover:bg-zinc-100 dark:hover:bg-zinc-800 ${
                    entry.slug === projectSlug
                      ? 'font-semibold text-orange-600 dark:text-orange-400'
                      : 'text-zinc-700 dark:text-zinc-300'
                  }`}
                >
                  <span className="truncate">{entry.name}</span>
                  <span className="font-mono text-[10px] text-zinc-400">
                    {entry.slug}
                  </span>
                </Link>
              ))}
            </div>
          ) : null}
        </div>
      </div>

      {/* The menu */}
      <nav
        aria-label="Project"
        className="min-h-0 flex-1 space-y-5 overflow-y-auto px-3 py-4 [scrollbar-width:thin]"
      >
        {groups.map((group) => (
          <div key={group.label}>
            <div className="mb-1.5 px-3 text-[10px] font-semibold tracking-wider text-zinc-400 uppercase dark:text-zinc-500">
              {group.label}
            </div>
            <div className="space-y-0.5">
              {group.items.map((item) => {
                const Icon = ITEM_ICONS[item.id];
                const active =
                  pathname === item.href ||
                  pathname.startsWith(`${item.href}/`);
                return (
                  <Link
                    key={item.id}
                    href={item.href}
                    aria-current={active ? 'page' : undefined}
                    className={`flex w-full items-center gap-2.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                      active
                        ? 'rounded-l-none border-l-2 border-orange-500 bg-zinc-100 text-zinc-900 dark:bg-zinc-900 dark:text-zinc-100'
                        : 'text-zinc-600 hover:bg-zinc-100/70 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-900/50 dark:hover:text-zinc-100'
                    }`}
                  >
                    {Icon ? (
                      <Icon
                        className={`h-3.5 w-3.5 shrink-0 ${active ? 'text-orange-500' : 'text-zinc-400'}`}
                        aria-hidden
                      />
                    ) : null}
                    <span className="truncate">{item.label}</span>
                  </Link>
                );
              })}
            </div>
          </div>
        ))}
      </nav>

      {/* The foot */}
      <div className="relative shrink-0 space-y-2.5 border-t border-zinc-200 p-4 dark:border-zinc-800/80">
        <div className="flex items-center justify-between font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
          <span className="truncate font-semibold text-zinc-800 dark:text-zinc-200">
            {projectName}
          </span>
          <span className="truncate">*.apps.{PLATFORM_DOMAIN}</span>
        </div>

        <div className="flex items-center justify-between">
          <Link
            href="/overview"
            className="text-xs text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100"
          >
            Platform overview
          </Link>
          <ThemeToggle />
        </div>

        <AccountMenu name={userName} email={userEmail} />
      </div>
    </aside>
  );
}
