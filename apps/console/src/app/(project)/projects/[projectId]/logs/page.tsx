import { redirect } from 'next/navigation';

import { getProject } from '@/lib/api/project';
import { getProjectLogs, type LogLine } from '@/lib/api/metrics';
import { LogLevelChart } from '@/components/design/charts';
import { LogTerminal, type LogLevel, type ViewerEntry } from '@/components/project/log-terminal';
import type { LevelCounts } from '@/lib/design/types';

export const metadata = { title: 'Logs' };

/**
 * What this project has written down.
 *
 * The lines come from Loki — the machine's own store of what the
 * project's containers wrote. The level a line carries is read off the
 * line itself: a plain log line says its own severity in its words.
 */
export default async function ProjectLogsPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;

  const project = await getProject(projectId).catch(() => null);
  if (!project) redirect('/projects');

  // The project's own containers' lines, newest first.
  const lines = await getProjectLogs(project.slug);

  const streams = Array.from(new Set(lines.map((line) => line.source)));
  const counts = countsFromLines(lines);
  const entries: ViewerEntry[] = lines.map((line, index) => ({
    id: `${line.at}-${index}`,
    timestamp: timestampOf(line.at),
    level: levelOf(line.line),
    stream: line.source,
    message: line.line,
  }));

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-6 py-8 lg:px-10">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
            Logs
          </h1>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
            The machine&apos;s logs for {project.name}, indexed by Loki.
          </p>
        </div>
      </div>

      {/* The numbers */}
      <section className="p-6 rounded-lg border border-zinc-200 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/40 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              The numbers
            </h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              Severity distribution across {entries.length} entries and{' '}
              {streams.length} streams
            </p>
          </div>
          <div className="flex items-center gap-6 text-xs font-mono tabular-nums">
            <span>
              Entries:{' '}
              <strong className="text-zinc-900 dark:text-zinc-100">
                {entries.length}
              </strong>
            </span>
            <span>
              Streams:{' '}
              <strong className="text-zinc-900 dark:text-zinc-100">
                {streams.length}
              </strong>
            </span>
          </div>
        </div>

        <LogLevelChart counts={counts} />
      </section>

      <LogTerminal entries={entries} streams={streams} />
    </div>
  );
}

/**
 * The level a plain line carries, read off its own words.
 *
 * A line that says "ECONNREFUSED" is not marked error by the console
 * making it up — the word is in the line.
 */
function levelOf(line: string): LogLevel {
  const l = line.toLowerCase();
  if (/\b(fatal|panic)\b/.test(l)) return 'fatal';
  if (/\b(error|errors|exception|failed|failure|econnrefused|unreachable)\b/.test(l)) {
    return 'error';
  }
  if (/\b(warn|warning|warned|deprecat)\b/.test(l)) return 'warn';
  if (/\bdebug\b/.test(l)) return 'debug';
  return 'info';
}

function countsFromLines(lines: LogLine[]): LevelCounts {
  const counts: LevelCounts = {
    debug: 0,
    info: 0,
    warn: 0,
    error: 0,
    fatal: 0,
  };
  for (const line of lines) {
    counts[levelOf(line.line)] += 1;
  }
  return counts;
}

/** Loki's timestamps are nanoseconds; a wall-clock time is what a person reads. */
function timestampOf(at: string): string {
  const ms = Number(at) / 1_000_000;
  if (!Number.isFinite(ms)) return at;
  return new Date(ms).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}
