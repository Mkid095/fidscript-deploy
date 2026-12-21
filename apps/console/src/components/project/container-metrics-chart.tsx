'use client';

import type { Series } from '@/lib/api/metrics';

/**
 * The containers' own numbers, the way the platform reads them.
 *
 * Each series is one container's line; whatever the collector labels are is
 * what is shown — no replica pair is assumed, and a project with one
 * running container draws one line, not two.
 */

const COLORS = ['#f97316', '#0ea5e9', '#f59e0b', '#71717a'];

const PAD_T = 12;
const PAD_B = 22;
const PLOT_H = 150 - PAD_T - PAD_B;

function valueY(value: number, scale: number): number {
  const s = Math.max(scale, 1);
  const clamped = Math.min(value, s);
  return PAD_T + PLOT_H - (clamped / s) * PLOT_H;
}

function pathFor(points: Array<{ at: number; value: number }>, scale: number): string {
  if (points.length === 0) return '';
  const step = 594 / Math.max(points.length - 1, 1);
  return points
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${(34 + i * step).toFixed(1)} ${valueY(p.value, scale).toFixed(1)}`)
    .join(' ');
}

function timeLabel(at: number): string {
  return new Date(at).toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function ContainerMetricChart({
  title,
  unit,
  format,
  series,
  empty,
}: {
  title: string;
  /** One line per container, oldest first. */
  series: Series[];
  /** The scale's ceiling — the unit's top, not a demo number. */
  unit: number;
  /**
   * How a value reads in the ticks and the readout. A **name**, not a
   * function: a server page hands this to a client component, and
   * functions cannot cross that boundary.
   */
  format: 'percent' | 'plain' | 'gb';
  empty: string;
}) {
  const fmt = (value: number): string =>
    format === 'percent'
      ? `${value.toFixed(value < 10 ? 1 : 0)}%`
      : format === 'gb'
        ? `${(value / 1024 ** 3).toFixed(1)} GB`
        : String(Math.round(value));
  if (series.length === 0) {
    return (
      <div className="p-5 rounded-lg border border-dashed border-zinc-200 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/40 flex flex-col items-center justify-center gap-2 min-h-[180px]">
        <div className="text-xs font-medium text-zinc-900 dark:text-zinc-100">
          {title}
        </div>
        <div className="text-xs text-zinc-500 dark:text-zinc-400">{empty}</div>
      </div>
    );
  }

  const shown = series.slice(0, COLORS.length);
  const extra = series.length - shown.length;
  const last = shown.map((entry) => {
    const point = entry.points[entry.points.length - 1];
    return { name: entry.name, value: point?.value ?? 0, at: point?.at ?? 0 };
  });

  return (
    <div className="p-5 rounded-lg border border-zinc-200 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/40">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
          {title}
        </div>
        <div className="text-xs font-mono tabular-nums text-orange-600 dark:text-orange-400 truncate">
          {last
            .slice(0, 2)
            .map(
              (entry) =>
                `${entry.name} ${fmt(entry.value)} · ${timeLabel(entry.at)}`,
            )
            .join(' / ')}
        </div>
      </div>

      <svg viewBox="0 0 640 150" className="w-full h-36 overflow-visible select-none">
        {[0, 0.25, 0.5, 0.75, 1].map((fraction) => {
          const tick = unit * fraction;
          const y = valueY(tick, unit);
          return (
            <g key={fraction}>
              <line
                x1={34}
                x2={628}
                y1={y}
                y2={y}
                stroke="currentColor"
                strokeDasharray="2 4"
                className="text-zinc-200 dark:text-zinc-800"
              />
              <text
                x={28}
                y={y + 3}
                textAnchor="end"
                className="fill-zinc-400 text-[10px] font-mono tabular-nums"
              >
                {fmt(tick)}
              </text>
            </g>
          );
        })}
        {shown.map((entry, index) => (
          <path
            key={entry.name}
            d={pathFor(entry.points, unit)}
            fill="none"
            stroke={COLORS[index]}
            strokeWidth={index === 0 ? 2 : 1.5}
            strokeDasharray={index === 0 ? undefined : '3 3'}
          />
        ))}
      </svg>

      <div className="mt-2 flex flex-wrap items-center gap-4 text-[11px] font-mono text-zinc-500 dark:text-zinc-400 tabular-nums">
        {shown.map((entry, index) => (
          <span key={entry.name} className="flex items-center gap-1.5">
            <span
              className="h-2 w-2 rounded-xs"
              style={{ backgroundColor: COLORS[index] }}
            />
            <span>{entry.name}</span>
          </span>
        ))}
        {extra > 0 ? <span>+{extra} more</span> : null}
      </div>
    </div>
  );
}
