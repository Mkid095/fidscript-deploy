'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { ChevronRight } from 'lucide-react';

import { CopyButton } from '@/components/design/ui';

/**
 * The project's top bar, in the new design.
 *
 * The breadcrumb says where the screen sits — Projects, the project, the
 * screen — and the right side carries the address the project answers
 * under, with the way to copy it. What is live on the platform right now
 * sits in the same bar, in the small state.
 */
const PAGE_LABELS: Array<{ match: string; label: string }> = [
  { match: 'overview', label: 'Overview' },
  { match: 'members', label: 'Members' },
  { match: 'activity', label: 'Activity' },
  { match: 'backend', label: 'Backend' },
  { match: 'connect', label: 'Connect' },
  { match: 'deployments', label: 'Deployments' },
  { match: 'domains', label: 'Domains' },
  { match: 'databases', label: 'Databases' },
  { match: 'functions', label: 'Functions' },
  { match: 'email', label: 'Email' },
  { match: 'packages', label: 'Packages' },
  { match: 'monitoring', label: 'Monitoring' },
  { match: 'logs', label: 'Logs' },
  { match: 'settings', label: 'Settings' },
  { match: 'whatsapp', label: 'WhatsApp' },
];

export function ProjectTopbar({
  projectName,
  projectSlug,
  liveUrl,
  liveState,
}: {
  projectName: string;
  projectSlug: string;
  /** The project's live application's address, when one is up. */
  liveUrl: string | null;
  liveState: 'live' | 'building' | 'none';
}) {
  const pathname = usePathname();
  const segment =
    pathname
      .split('/')
      .filter((part) => part !== 'projects' && part !== projectSlug)[0] ??
    '';
  const page = PAGE_LABELS.find((entry) => segment.startsWith(entry.match));

  const apex = `https://${projectSlug}.apps.${
    process.env.NEXT_PUBLIC_PLATFORM_DOMAIN ?? 'fidscript.com'
  }`;

  return (
    <div className="flex h-14 shrink-0 items-center justify-between gap-4 border-b border-zinc-200 bg-white/80 px-6 backdrop-blur-xs dark:border-zinc-800/80 dark:bg-zinc-950/80 lg:px-10">
      <div className="flex min-w-0 items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
        <Link
          href="/projects"
          className="hover:text-zinc-900 dark:hover:text-zinc-100"
        >
          Projects
        </Link>
        <ChevronRight className="h-3.5 w-3.5 shrink-0" />
        <Link
          href={`/projects/${projectSlug}/overview`}
          className="truncate font-medium text-zinc-900 dark:text-zinc-100"
        >
          {projectName}
        </Link>
        {page ? (
          <>
            <ChevronRight className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{page.label}</span>
          </>
        ) : null}
      </div>

      <div className="flex shrink-0 items-center gap-2">
        {liveState === 'building' ? (
          <span className="font-mono text-xs text-amber-600 dark:text-amber-400">
            building…
          </span>
        ) : null}
        <span className="hidden font-mono text-xs text-zinc-500 sm:inline dark:text-zinc-400">
          {apex.replace(/^https?:\/\//, '')}
        </span>
        <CopyButton value={liveUrl ?? apex} label="Copy URL" />
      </div>
    </div>
  );
}
