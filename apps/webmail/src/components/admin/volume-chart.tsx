'use client';

/**
 * The send-volume charts.
 *
 * The bars are the application's own counters at the submission proxy —
 * what actually went out, and what was refused — so a flat line means a
 * quiet hour, not a broken chart. Sent is the accent; refused is the
 * danger, stacked on top so a spike of rejections cannot hide behind the
 * sends.
 */

interface Point {
  label: string;
  sent: number;
  rejected: number;
}

function Legend() {
  return (
    <div className="flex items-center gap-3 text-[11px] text-text-dim">
      <span className="inline-flex items-center gap-1.5">
        <span className="inline-block size-2.5 rounded-sm bg-accent" /> Sent
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span className="inline-block size-2.5 rounded-sm bg-danger" /> Rejected
      </span>
    </div>
  );
}

/**
 * A stacked bar chart. One series of points, a fixed pixel height, the
 * time labels thinned so they never collide.
 */
export function VolumeChart({
  points,
  height = 140,
  labelEvery = 4,
  ariaLabel,
}: {
  points: Point[];
  height?: number;
  labelEvery?: number;
  ariaLabel: string;
}) {
  const max = Math.max(1, ...points.map((p) => p.sent + p.rejected));
  const width = 720;
  const pad = 6;
  const chartH = height;
  const bw = (width - pad * 2) / Math.max(1, points.length);

  return (
    <div>
      <svg
        viewBox={`0 0 ${width} ${chartH + 22}`}
        className="w-full"
        role="img"
        aria-label={ariaLabel}
      >
        {points.map((p, i) => {
          const total = p.sent + p.rejected;
          const barH = (total / max) * chartH;
          const sentH = total === 0 ? 0 : (p.sent / total) * barH;
          const x = pad + i * bw;
          return (
            <g key={p.label}>
              <rect
                x={x + 1}
                y={chartH - barH + 1}
                width={Math.max(1, bw - 2)}
                height={Math.max(0, barH - sentH)}
                rx={2}
                className="fill-danger"
                opacity={0.85}
              />
              <rect
                x={x + 1}
                y={chartH - sentH + 1}
                width={Math.max(1, bw - 2)}
                height={Math.max(0, sentH)}
                rx={2}
                className="fill-accent"
              />
              {total === 0 ? (
                <rect
                  x={x + 1}
                  y={chartH - 1}
                  width={Math.max(1, bw - 2)}
                  height={1.5}
                  className="fill-rail"
                />
              ) : null}
              {i % labelEvery === 0 ? (
                <text
                  x={x + bw / 2}
                  y={chartH + 15}
                  textAnchor="middle"
                  className="fill-text-dim font-mono text-[9px]"
                >
                  {p.label}
                </text>
              ) : null}
            </g>
          );
        })}
      </svg>
      <div className="mt-2">
        <Legend />
      </div>
    </div>
  );
}

/** A flat row of daily totals, for the 30-day view. */
export function DailyStrip({ points, ariaLabel }: { points: Point[]; ariaLabel: string }) {
  const max = Math.max(1, ...points.map((p) => p.sent + p.rejected));
  return (
    <div>
      <div className="flex h-24 items-end gap-1">
        {points.map((p) => {
          const total = p.sent + p.rejected;
          const pct = (total / max) * 100;
          return (
            <div key={p.label} className="group relative flex-1">
              <div
                className="flex h-full w-full flex-col-reverse overflow-hidden rounded-sm bg-surface-3"
                title={`${p.label}: ${p.sent} sent, ${p.rejected} rejected`}
              >
                <div
                  className="w-full bg-accent transition-[height]"
                  style={{ height: total === 0 ? 0 : `${(p.sent / total) * pct}%` }}
                />
                <div
                  className="w-full bg-danger"
                  style={{ height: total === 0 ? 0 : `${(p.rejected / total) * pct}%` }}
                />
              </div>
            </div>
          );
        })}
      </div>
      <div className="mt-1.5 flex items-center justify-between">
        <span className="font-mono text-[10px] text-text-dim">
          {points.length ? points[0].label : '—'}
        </span>
        <span className="font-mono text-[10px] text-text-dim">
          {points.length ? points[points.length - 1].label : '—'}
        </span>
      </div>
      <div className="sr-only">{ariaLabel}</div>
      <div className="mt-2">
        <Legend />
      </div>
    </div>
  );
}
