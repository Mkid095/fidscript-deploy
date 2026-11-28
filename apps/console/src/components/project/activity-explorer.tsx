'use client';

import { useMemo, useState } from 'react';
import { Search } from 'lucide-react';

import { ScrollArea } from '@/components/design/ui';
import { ActivityHistogramChart } from '@/components/design/charts';
import type { ActivityDay } from '@/lib/design/types';
import type { ProjectEvent } from '@/lib/api/resources';
import { sayEvent, sayWhen } from '@/lib/events';

type Category = 'all' | 'deployments' | 'domains' | 'database' | 'security';

const CATEGORIES: Array<{ id: Category; label: string }> = [
  { id: 'all', label: 'all' },
  { id: 'deployments', label: 'deployments' },
  { id: 'domains', label: 'domains' },
  { id: 'database', label: 'database' },
  { id: 'security', label: 'security' },
];

/**
 * The category an event falls in, from its own name.
 *
 * The platform's names are exact: `deployments.deployment.*` is a build,
 * `domains.*` is a name, `database.*` is data, and the people-and-keys
 * names are the security half. A name that is none of those shows under
 * "all" only — the console does not file it where it does not belong.
 */
function categoryOf(type: string): Category | null {
  if (
    type.startsWith('deployments.deployment.') ||
    type.startsWith('deployment.')
  ) {
    return 'deployments';
  }
  if (type.startsWith('domains.') || type.startsWith('domain.')) {
    return 'domains';
  }
  if (type.startsWith('database.')) {
    return 'database';
  }
  if (
    type.startsWith('projects.member.') ||
    type.startsWith('projects.invitation.') ||
    type.startsWith('projects.api_key.')
  ) {
    return 'security';
  }
  return null;
}

function dayKey(iso: string): string {
  return iso.slice(0, 10);
}

/** The seven calendar days the volume is counted over, UTC. */
function lastSevenDays(): string[] {
  const days: string[] = [];
  for (let i = 6; i >= 0; i -= 1) {
    days.push(new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10));
  }
  return days;
}

function prettyDay(key: string): string {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

/**
 * The project's activity, in the design's shape: the seven-day volume,
 * and the filterable log of everything the platform recorded.
 *
 * The volume is counted from the events on record — not a forecast — and
 * the log is the platform's own words for each of them.
 */
export function ActivityExplorer({ events }: { events: ProjectEvent[] }) {
  const [category, setCategory] = useState<Category>('all');
  const [search, setSearch] = useState('');

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return events.filter((event) => {
      if (category !== 'all' && categoryOf(event.type) !== category) return false;
      if (
        q &&
        !sayEvent(event.type).toLowerCase().includes(q) &&
        !event.type.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [events, category, search]);

  const histogram: ActivityDay[] = useMemo(() => {
    const days = lastSevenDays();
    return days.map((key) => {
      const inDay = events.filter((event) => dayKey(event.timestamp) === key);
      return {
        day: prettyDay(key),
        deployments: inDay.filter(
          (event) => categoryOf(event.type) === 'deployments',
        ).length,
        domains: inDay.filter((event) => categoryOf(event.type) === 'domains')
          .length,
        database: inDay.filter(
          (event) => categoryOf(event.type) === 'database',
        ).length,
      };
    });
  }, [events]);

  return (
    <>
      {/* The volume */}
      <section className="space-y-4 rounded-lg border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-zinc-900/40">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            7-day event volume
          </h2>
          <span className="font-mono text-xs tabular-nums text-zinc-500">
            {events.length} total recorded
          </span>
        </div>
        <ActivityHistogramChart countsByDay={histogram} />
      </section>

      {/* The log */}
      <section className="overflow-hidden rounded-lg border border-zinc-200 bg-white dark:border-zinc-800/80 dark:bg-zinc-900/40">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-zinc-200 px-6 py-4 dark:border-zinc-800/80">
          <div className="relative w-full sm:w-64">
            <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
            <input
              type="text"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Filter events or messages…"
              className="w-full pl-8 pr-3 py-1.5 text-xs rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-orange-500/40"
            />
          </div>

          <div className="flex items-center gap-1 rounded-lg border border-zinc-200 bg-zinc-100 p-0.5 dark:border-zinc-800 dark:bg-zinc-900">
            {CATEGORIES.map((entry) => (
              <button
                key={entry.id}
                type="button"
                onClick={() => setCategory(entry.id)}
                className={`shrink-0 whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  category === entry.id
                    ? 'bg-white text-zinc-900 dark:bg-zinc-800 dark:text-zinc-100'
                    : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
                }`}
              >
                {entry.label}
              </button>
            ))}
          </div>
        </div>

        <ScrollArea
          orientation="vertical"
          className="max-h-[460px] divide-y divide-zinc-200 dark:divide-zinc-800/80"
        >
          {filtered.length === 0 ? (
            <div className="p-8 text-center text-xs text-zinc-500 dark:text-zinc-400">
              {events.length === 0
                ? 'Nothing has happened yet — every change in this project will show up here.'
                : 'No activity events match this filter.'}
            </div>
          ) : (
            filtered.map((event) => (
              <div
                key={event.id}
                className="flex flex-wrap items-center justify-between gap-4 px-6 py-3.5 text-xs"
              >
                <div className="min-w-0">
                  <div className="font-mono font-medium text-zinc-900 dark:text-zinc-100">
                    {sayEvent(event.type)}
                  </div>
                  <div className="mt-0.5 font-mono text-[11px] text-zinc-400">
                    {event.type}
                  </div>
                </div>
                <div className="shrink-0 text-right font-mono text-[11px] tabular-nums text-zinc-400">
                  {sayWhen(event.timestamp)}
                </div>
              </div>
            ))
          )}
        </ScrollArea>
      </section>
    </>
  );
}
