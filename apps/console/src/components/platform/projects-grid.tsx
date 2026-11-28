'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { ArrowUpRight, Search } from 'lucide-react';

import { MiniSparkline } from '@/components/design/charts';

/**
 * The projects grid, in the new design.
 *
 * A search box and a three-column grid of the workspaces; a card opens
 * the project's console. The counts and the cadence sparkline are the
 * project's own numbers, handed over by the page.
 */
export interface ProjectCard {
  id: string;
  name: string;
  slug: string;
  status: string;
  description: string | null;
  deploymentsCount: number;
  domainsCount: number;
  databasesCount: number;
  sparkline: number[];
  lastDeployed: string | null;
}

export function ProjectsGrid({ projects }: { projects: ProjectCard[] }) {
  const router = useRouter();
  const [query, setQuery] = React.useState('');

  const filtered = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return projects;
    return projects.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.slug.toLowerCase().includes(q) ||
        (p.description ?? '').toLowerCase().includes(q),
    );
  }, [projects, query]);

  return (
    <div className="mx-auto max-w-7xl space-y-8 px-6 py-8 lg:px-10">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
            Projects
          </h1>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
            One application per project — its code, its domains, its data.
            Open a workspace to manage it.
          </p>
        </div>

        <div className="relative w-full sm:w-64">
          <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter projects…"
            className="w-full rounded-md border border-zinc-200 bg-white py-1.5 pr-3 pl-8 text-xs text-zinc-900 placeholder:text-zinc-400 focus:outline-none focus:ring-2 focus:ring-orange-500/40 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
          />
        </div>
      </div>

      {projects.length === 0 ? (
        <div className="rounded-lg border border-dashed border-zinc-200 p-10 text-center text-sm text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
          No projects yet. Make the first one — the button is in the bar
          above.
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-lg border border-dashed border-zinc-200 p-10 text-center text-sm text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
          Nothing matches &ldquo;{query}&rdquo;.
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
          {filtered.map((proj) => (
            <div
              key={proj.id}
              onClick={() => router.push(`/projects/${proj.slug}`)}
              className="group flex cursor-pointer flex-col justify-between gap-6 rounded-lg border border-zinc-200 bg-white p-6 transition-colors hover:border-orange-500/50 dark:border-zinc-800/80 dark:bg-zinc-900/40"
            >
              <div>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="truncate text-base font-semibold text-zinc-900 transition-colors group-hover:text-orange-500 dark:text-zinc-100">
                      {proj.name}
                    </h3>
                    <div className="mt-0.5 truncate font-mono text-xs text-zinc-500 dark:text-zinc-400">
                      {proj.slug}
                    </div>
                  </div>
                  <span className="shrink-0 text-xs font-medium text-emerald-600 dark:text-emerald-400">
                    {proj.status.toLowerCase()}
                  </span>
                </div>

                {proj.description ? (
                  <p className="mt-3 text-xs text-zinc-500 dark:text-zinc-400">
                    {proj.description}
                  </p>
                ) : null}
              </div>

              <div>
                <div className="flex items-end justify-between border-y border-zinc-200 py-3.5 dark:border-zinc-800/80">
                  <div className="grid grid-cols-3 gap-5">
                    {(
                      [
                        ['Deployments', proj.deploymentsCount],
                        ['Domains', proj.domainsCount],
                        ['Databases', proj.databasesCount],
                      ] as const
                    ).map(([label, value]) => (
                      <div key={label}>
                        <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                          {label}
                        </div>
                        <div className="mt-0.5 font-mono text-base font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                          {value}
                        </div>
                      </div>
                    ))}
                  </div>
                  <MiniSparkline
                    data={proj.sparkline}
                    accent={proj.deploymentsCount > 0}
                  />
                </div>

                <div className="mt-3 flex items-center justify-between text-xs tabular-nums text-zinc-500 dark:text-zinc-400">
                  <span>
                    {proj.lastDeployed
                      ? `Last deployed ${proj.lastDeployed}`
                      : 'Nothing has run yet'}
                  </span>
                  <span className="inline-flex items-center gap-1 font-medium text-orange-600 dark:text-orange-400">
                    <span>Open</span>
                    <ArrowUpRight className="h-3.5 w-3.5" />
                  </span>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
