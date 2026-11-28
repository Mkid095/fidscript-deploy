'use client';

import { useMemo, useState } from 'react';
import { Search, Terminal } from 'lucide-react';

import { ScrollArea } from '@/components/design/ui';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'fatal';

export interface ViewerEntry {
  id: string;
  timestamp: string;
  level: LogLevel;
  stream: string;
  message: string;
}

/**
 * The terminal the design's log page is built around.
 *
 * Search, a stream select, and the level tabs filter what is already on
 * screen — nothing is appended, nothing is invented. The rows are the
 * project's own lines, and a line's level is read off its text, which is
 * all a plain log line can say.
 */
export function LogTerminal({
  entries,
  streams,
}: {
  entries: ViewerEntry[];
  streams: string[];
}) {
  const [levelFilter, setLevelFilter] = useState<'all' | LogLevel>('all');
  const [streamFilter, setStreamFilter] = useState('all');
  const [search, setSearch] = useState('');

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return entries.filter((entry) => {
      if (levelFilter !== 'all' && entry.level !== levelFilter) return false;
      if (streamFilter !== 'all' && entry.stream !== streamFilter) return false;
      if (
        q &&
        !entry.message.toLowerCase().includes(q) &&
        !entry.stream.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [entries, levelFilter, streamFilter, search]);

  return (
    <section className="rounded-lg border border-zinc-200 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/40 overflow-hidden">
      <div className="px-6 py-4 border-b border-zinc-200 dark:border-zinc-800/80 flex flex-wrap items-center justify-between gap-4">
        <div className="relative w-full sm:w-72">
          <Search className="h-3.5 w-3.5 text-zinc-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search log lines..."
            className="w-full pl-8 pr-3 py-1.5 text-xs font-mono rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 focus:outline-none focus:ring-2 focus:ring-orange-500/40"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={streamFilter}
            onChange={(event) => setStreamFilter(event.target.value)}
            className="px-2.5 py-1.5 text-xs font-mono rounded-md border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900"
          >
            <option value="all">All streams</option>
            {streams.map((stream) => (
              <option key={stream} value={stream}>
                {stream}
              </option>
            ))}
          </select>

          <div className="flex items-center gap-1 p-0.5 rounded-lg bg-zinc-100 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800">
            {(['all', 'debug', 'info', 'warn', 'error', 'fatal'] as const).map(
              (level) => (
                <button
                  key={level}
                  type="button"
                  onClick={() => setLevelFilter(level)}
                  className={`px-2 py-1 text-xs font-mono rounded-md transition-colors ${
                    levelFilter === level
                      ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-xs'
                      : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                  }`}
                >
                  {level}
                </button>
              ),
            )}
          </div>
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="p-10 text-center space-y-2 bg-zinc-950 text-zinc-400">
          <Terminal className="h-5 w-5 mx-auto text-zinc-600" />
          <div className="text-xs font-medium text-zinc-200">
            No log entries match
          </div>
          <p className="text-xs text-zinc-500">
            {entries.length === 0
              ? 'Streams from running containers appear automatically.'
              : 'Loosen the filters, or clear the search.'}
          </p>
        </div>
      ) : (
        <ScrollArea
          orientation="vertical"
          className="max-h-[420px] bg-zinc-950 divide-y divide-zinc-900"
        >
          {filtered.map((entry) => {
            const levelColor =
              entry.level === 'error' || entry.level === 'fatal'
                ? 'text-rose-400'
                : entry.level === 'warn'
                  ? 'text-amber-400'
                  : entry.level === 'info'
                    ? 'text-sky-400'
                    : 'text-zinc-400';
            return (
              <div
                key={entry.id}
                className="px-5 py-2.5 flex items-start gap-4 text-xs font-mono hover:bg-zinc-900/60"
              >
                <span className="text-zinc-500 tabular-nums shrink-0">
                  {entry.timestamp}
                </span>
                <span
                  className={`uppercase w-12 shrink-0 font-semibold ${levelColor}`}
                >
                  {entry.level}
                </span>
                <span className="text-zinc-500 w-28 shrink-0 truncate">
                  {entry.stream}
                </span>
                <span className="text-zinc-200 break-all">
                  {entry.message}
                </span>
              </div>
            );
          })}
        </ScrollArea>
      )}
    </section>
  );
}
