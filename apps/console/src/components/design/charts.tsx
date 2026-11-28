'use client';

import { useMemo, useState } from 'react';
import {
  ActivityDay,
  BuildBar,
  EmailDay,
  LevelCounts,
  ReplicaPoint,
  TelemetryPoint,
  TimeWindow,
  VelocityPoint,
  VelocityRange,
} from '@/lib/design/types';

/**
 * The chart set of the FIDSCRIPTUI design, ported to the console.
 *
 * Every chart is hand-rolled SVG — no chart library, like the design's
 * `charts.tsx`. The mock data the design shipped with is gone: each chart
 * takes its series as a prop, and the scales (telemetry) come with the data.
 */

export function MiniSparkline({
  data,
  accent = false,
}: {
  data: number[];
  accent?: boolean;
}) {
  const max = Math.max(...data, 1);
  const width = 84;
  const height = 24;
  const step = width / Math.max(data.length - 1, 1);
  const points = data
    .map(
      (val, i) =>
        `${(i * step).toFixed(1)},${(
          height - 3 - (val / max) * (height - 6)
        ).toFixed(1)}`,
    )
    .join(' ');

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className="overflow-visible"
    >
      <polyline
        fill="none"
        stroke={accent ? '#f97316' : 'currentColor'}
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={points}
        className={accent ? '' : 'text-zinc-400 dark:text-zinc-500'}
      />
    </svg>
  );
}

export function DeploymentVelocityChart({
  data,
  range,
  onRangeChange,
  selectedDate,
  onSelectDate,
}: {
  data: VelocityPoint[];
  range: VelocityRange;
  onRangeChange: (r: VelocityRange) => void;
  selectedDate: string | null;
  onSelectDate: (d: string | null) => void;
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const sliceCount = range === '7d' ? 7 : range === '14d' ? 14 : 30;
  const visible = useMemo(
    () => data.slice(-sliceCount),
    [data, sliceCount],
  );
  const maxTotal = useMemo(
    () => Math.max(...visible.map((d) => d.success + d.blocked + d.failed), 3),
    [visible],
  );

  const svgW = 640;
  const svgH = 210;
  const padL = 28;
  const padR = 12;
  const padT = 16;
  const padB = 26;
  const plotW = svgW - padL - padR;
  const plotH = svgH - padT - padB;
  const slotW = plotW / Math.max(visible.length, 1);
  const barW = Math.min(20, Math.max(8, slotW * 0.56));

  const activePoint = hoverIdx !== null ? visible[hoverIdx] : null;
  const totalSuccess = visible.reduce((a, b) => a + b.success, 0);
  const totalBlocked = visible.reduce((a, b) => a + b.blocked, 0);
  const totalFailed = visible.reduce((a, b) => a + b.failed, 0);

  return (
    <div className="flex flex-col">
      <div className="flex flex-wrap items-center justify-between gap-4 mb-5">
        <div>
          <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            Deployment velocity &amp; outcomes
          </h3>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-zinc-500 dark:text-zinc-400 tabular-nums">
            <span className="text-emerald-600 dark:text-emerald-400 font-medium">
              {totalSuccess} succeeded
            </span>
            <span aria-hidden="true">·</span>
            <span className="text-amber-600 dark:text-amber-400 font-medium">
              {totalBlocked} blocked
            </span>
            <span aria-hidden="true">·</span>
            <span className="text-rose-600 dark:text-rose-400 font-medium">
              {totalFailed} failed
            </span>
            {selectedDate && (
              <>
                <span aria-hidden="true">·</span>
                <button
                  onClick={() => onSelectDate(null)}
                  className="text-orange-600 dark:text-orange-400 hover:underline font-medium"
                >
                  Clear {selectedDate}
                </button>
              </>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1 p-0.5 rounded-lg bg-zinc-100 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800">
          {(['7d', '14d', '30d'] as VelocityRange[]).map((r) => (
            <button
              key={r}
              onClick={() => onRangeChange(r)}
              className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 tabular-nums ${
                range === r
                  ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-xs'
                  : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
              }`}
            >
              {r}
            </button>
          ))}
        </div>
      </div>

      {visible.length === 0 ? (
        <div className="flex h-52 items-center justify-center rounded-lg border border-dashed border-zinc-200 dark:border-zinc-800 text-sm text-zinc-500 dark:text-zinc-400">
          No deployments in this window
        </div>
      ) : (
        <div className="relative w-full">
          <svg
            viewBox={`0 0 ${svgW} ${svgH}`}
            className="w-full h-52 select-none overflow-visible"
          >
            {[0, 1, 2, 3].map((tick) => {
              const val = Math.round((maxTotal / 3) * tick);
              const y = padT + plotH - (val / maxTotal) * plotH;
              return (
                <g key={tick}>
                  <line
                    x1={padL}
                    x2={svgW - padR}
                    y1={y}
                    y2={y}
                    stroke="currentColor"
                    strokeDasharray={tick === 0 ? undefined : '2 4'}
                    className="text-zinc-200 dark:text-zinc-800/80"
                  />
                  <text
                    x={padL - 8}
                    y={y + 3}
                    textAnchor="end"
                    className="fill-zinc-400 dark:fill-zinc-500 text-[10px] font-mono tabular-nums"
                  >
                    {val}
                  </text>
                </g>
              );
            })}

            {visible.map((d, idx) => {
              const xCenter = padL + idx * slotW + slotW / 2;
              const x = xCenter - barW / 2;
              const total = d.success + d.blocked + d.failed;
              const hSuccess = (d.success / maxTotal) * plotH;
              const hBlocked = (d.blocked / maxTotal) * plotH;
              const hFailed = (d.failed / maxTotal) * plotH;

              const ySuccess = padT + plotH - hSuccess;
              const yBlocked = ySuccess - hBlocked;
              const yFailed = yBlocked - hFailed;
              const isHovered = hoverIdx === idx;
              const isSelected = selectedDate === d.date;

              const showLabel =
                visible.length <= 14
                  ? idx % 2 === 0 || idx === visible.length - 1
                  : idx % 5 === 0 || idx === visible.length - 1;

              return (
                <g
                  key={d.date}
                  className="cursor-pointer"
                  onMouseEnter={() => setHoverIdx(idx)}
                  onMouseLeave={() => setHoverIdx(null)}
                  onClick={() => onSelectDate(isSelected ? null : d.date)}
                >
                  <rect
                    x={padL + idx * slotW}
                    y={padT}
                    width={slotW}
                    height={plotH}
                    fill="transparent"
                  />

                  {(isHovered || isSelected) && (
                    <rect
                      x={padL + idx * slotW + 2}
                      y={padT}
                      width={Math.max(slotW - 4, 4)}
                      height={plotH}
                      rx={4}
                      className="fill-zinc-100 dark:fill-zinc-800/50"
                    />
                  )}

                  {total === 0 && (
                    <rect
                      x={x}
                      y={padT + plotH - 2}
                      width={barW}
                      height={2}
                      rx={1}
                      className="fill-zinc-200 dark:fill-zinc-800"
                    />
                  )}

                  {d.success > 0 && (
                    <rect
                      x={x}
                      y={ySuccess}
                      width={barW}
                      height={Math.max(hSuccess - 1, 2)}
                      rx={2}
                      className={`transition-opacity ${
                        isHovered || isSelected
                          ? 'fill-emerald-400'
                          : 'fill-emerald-500/85'
                      }`}
                    />
                  )}
                  {d.blocked > 0 && (
                    <rect
                      x={x}
                      y={yBlocked}
                      width={barW}
                      height={Math.max(hBlocked - 1, 2)}
                      rx={2}
                      className="fill-amber-500"
                    />
                  )}
                  {d.failed > 0 && (
                    <rect
                      x={x}
                      y={yFailed}
                      width={barW}
                      height={Math.max(hFailed - 1, 2)}
                      rx={2}
                      className="fill-rose-500"
                    />
                  )}

                  {showLabel && (
                    <text
                      x={xCenter}
                      y={svgH - 6}
                      textAnchor="middle"
                      className={`text-[10px] font-mono tabular-nums ${
                        isHovered || isSelected
                          ? 'fill-zinc-900 dark:fill-zinc-100 font-semibold'
                          : 'fill-zinc-400 dark:fill-zinc-500'
                      }`}
                    >
                      {d.date}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>

          {activePoint && hoverIdx !== null && (
            <div
              className="pointer-events-none absolute top-2 z-10 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white/95 dark:bg-zinc-900/95 px-3 py-2 shadow-sm backdrop-blur-xs text-xs tabular-nums"
              style={{
                left: `${Math.min(
                  Math.max((hoverIdx / visible.length) * 100, 8),
                  72,
                )}%`,
              }}
            >
              <div className="font-semibold text-zinc-900 dark:text-zinc-100 mb-1">
                {activePoint.date}
              </div>
              <div className="flex items-center gap-3 text-zinc-600 dark:text-zinc-300">
                <span>Success: {activePoint.success}</span>
                <span>Blocked: {activePoint.blocked}</span>
                <span>Failed: {activePoint.failed}</span>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function StorageCompositionChart({
  segments,
  totalGb,
}: {
  segments: Array<{
    id: string;
    label: string;
    gb: number;
    note: string;
    colorClass: string;
    hex: string;
  }>;
  totalGb: number;
}) {
  const [activeId, setActiveId] = useState<string | null>(null);
  const active = segments.find((s) => s.id === activeId) || segments[0];

  const usedGb = segments
    .filter((s) => s.id !== 'free')
    .reduce((acc, s) => acc + s.gb, 0);
  const usedPct = Math.round((usedGb / Math.max(totalGb, 0.001)) * 100);

  const fmt = (gb: number) =>
    gb >= 1 ? `${gb.toFixed(1)} GB` : `${Math.round(gb * 1024)} MB`;

  return (
    <div className="flex flex-col h-full justify-between">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            Storage allocation
          </h3>
          <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
            Root filesystem breakdown across layers
          </p>
        </div>
        <div className="text-right tabular-nums">
          <div className="text-lg font-semibold font-mono text-zinc-900 dark:text-zinc-100">
            {usedGb.toFixed(1)}{' '}
            <span className="text-xs font-normal text-zinc-500">
              / {totalGb} GB
            </span>
          </div>
          <div
            className={`text-xs font-medium ${usedPct >= 85 ? 'text-amber-600 dark:text-amber-400' : 'text-zinc-500'}`}
          >
            {usedPct}% allocated
          </div>
        </div>
      </div>

      <div className="my-5">
        <div className="flex h-3 w-full overflow-hidden rounded-md bg-zinc-100 dark:bg-zinc-900 gap-0.5">
          {segments.map((seg) => {
            const pct = (seg.gb / Math.max(totalGb, 0.001)) * 100;
            const isActive = active.id === seg.id;
            return (
              <button
                key={seg.id}
                type="button"
                onMouseEnter={() => setActiveId(seg.id)}
                onFocus={() => setActiveId(seg.id)}
                onClick={() => setActiveId(seg.id)}
                aria-label={`${seg.label}: ${seg.gb} GB`}
                style={{ width: `${Math.max(pct, 1.5)}%` }}
                className={`h-full transition-opacity ${seg.colorClass} ${
                  activeId && !isActive ? 'opacity-45' : 'opacity-100'
                }`}
              />
            );
          })}
        </div>

        <div className="mt-3 flex items-center justify-between text-xs border-b border-zinc-200 dark:border-zinc-800/80 pb-3">
          <div className="flex items-center gap-2">
            <span
              className="h-2.5 w-2.5 rounded-xs shrink-0"
              style={{ backgroundColor: active.hex }}
            />
            <span className="font-medium text-zinc-900 dark:text-zinc-100">
              {active.label}
            </span>
            <span className="text-zinc-500 dark:text-zinc-400">
              · {active.note}
            </span>
          </div>
          <span className="font-mono tabular-nums font-medium text-zinc-900 dark:text-zinc-100">
            {fmt(active.gb)} ({((active.gb / Math.max(totalGb, 0.001)) * 100).toFixed(1)}%)
          </span>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-x-6 gap-y-2.5 text-xs">
        {segments.map((seg) => (
          <button
            key={seg.id}
            type="button"
            onMouseEnter={() => setActiveId(seg.id)}
            onClick={() => setActiveId(seg.id)}
            className={`flex items-center justify-between text-left py-1 rounded transition-colors ${
              active.id === seg.id
                ? 'text-zinc-900 dark:text-zinc-100 font-medium'
                : 'text-zinc-500 dark:text-zinc-400'
            }`}
          >
            <span className="flex items-center gap-2 truncate">
              <span
                className="h-2 w-2 rounded-xs shrink-0"
                style={{ backgroundColor: seg.hex }}
              />
              <span className="truncate">{seg.label}</span>
            </span>
            <span className="font-mono tabular-nums shrink-0 ml-2">
              {fmt(seg.gb)}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

export function TelemetryLineChart({
  points,
  windowRange,
  onWindowChange,
  windows,
  showCpu,
  showMem,
  onToggleCpu,
  onToggleMem,
  maxCores,
  maxMemGb,
}: {
  points: TelemetryPoint[];
  windowRange: TimeWindow;
  onWindowChange: (w: TimeWindow) => void;
  /** The windows the data source actually serves; the rest stay hidden. */
  windows: TimeWindow[];
  showCpu: boolean;
  showMem: boolean;
  onToggleCpu: () => void;
  onToggleMem: () => void;
  /** The scales — the machine's real cores and RAM, not a fixed demo scale. */
  maxCores: number;
  maxMemGb: number;
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const svgW = 720;
  const svgH = 240;
  const padL = 40;
  const padR = 16;
  const padT = 18;
  const padB = 28;
  const plotW = svgW - padL - padR;
  const plotH = svgH - padT - padB;

  const getX = (i: number) =>
    padL + (i / Math.max(points.length - 1, 1)) * plotW;
  const getCpuY = (v: number) =>
    padT + plotH - (Math.min(v, maxCores) / Math.max(maxCores, 0.001)) * plotH;
  const getMemY = (v: number) =>
    padT + plotH - (Math.min(v, maxMemGb) / Math.max(maxMemGb, 0.001)) * plotH;

  const cpuPath = points
    .map(
      (p, i) =>
        `${i === 0 ? 'M' : 'L'} ${getX(i).toFixed(1)} ${getCpuY(p.cpuCores).toFixed(1)}`,
    )
    .join(' ');
  const cpuArea =
    points.length > 0
      ? `${cpuPath} L ${getX(points.length - 1).toFixed(1)} ${(padT + plotH).toFixed(1)} L ${padL} ${(padT + plotH).toFixed(1)} Z`
      : '';
  const memPath = points
    .map(
      (p, i) =>
        `${i === 0 ? 'M' : 'L'} ${getX(i).toFixed(1)} ${getMemY(p.memoryGb).toFixed(1)}`,
    )
    .join(' ');

  const active =
    hoverIdx !== null && points[hoverIdx]
      ? points[hoverIdx]
      : points[points.length - 1];

  const cpuTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => maxCores * f);

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-4 mb-5">
        <div>
          <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            Host compute &amp; memory telemetry
          </h3>
          {active ? (
            <div className="mt-1 flex flex-wrap items-center gap-3 text-xs text-zinc-500 dark:text-zinc-400 tabular-nums">
              <span>{active.label}</span>
              <span aria-hidden="true">·</span>
              <span className="text-orange-600 dark:text-orange-400 font-mono font-medium">
                {active.cpuCores.toFixed(2)} / {maxCores.toFixed(1)} cores
              </span>
              <span aria-hidden="true">·</span>
              <span className="text-sky-600 dark:text-sky-400 font-mono font-medium">
                {active.memoryGb.toFixed(2)} / {maxMemGb.toFixed(1)} GB RAM
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono">
                {active.networkMbps.toFixed(1)} Mbps net
              </span>
            </div>
          ) : (
            <div className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
              Waiting for the first telemetry point
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 p-0.5 rounded-lg bg-zinc-100 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800">
            <button
              onClick={onToggleCpu}
              className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5 ${
                showCpu
                  ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-xs'
                  : 'text-zinc-500 dark:text-zinc-400'
              }`}
            >
              <span className="h-2 w-2 rounded-xs bg-orange-500" />
              <span>CPU</span>
            </button>
            <button
              onClick={onToggleMem}
              className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5 ${
                showMem
                  ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-xs'
                  : 'text-zinc-500 dark:text-zinc-400'
              }`}
            >
              <span className="h-2 w-2 rounded-xs bg-sky-500" />
              <span>Memory</span>
            </button>
          </div>

          <div className="flex items-center gap-1 p-0.5 rounded-lg bg-zinc-100 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800">
            {windows.map((w) => (
              <button
                key={w}
                onClick={() => onWindowChange(w)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 tabular-nums ${
                  windowRange === w
                    ? 'bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 shadow-xs'
                    : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                }`}
              >
                {w}
              </button>
            ))}
          </div>
        </div>
      </div>

      {points.length === 0 ? (
        <div className="flex h-60 items-center justify-center rounded-lg border border-dashed border-zinc-200 dark:border-zinc-800 text-sm text-zinc-500 dark:text-zinc-400">
          No telemetry in this window
        </div>
      ) : (
        <div className="relative w-full">
          <svg
            viewBox={`0 0 ${svgW} ${svgH}`}
            className="w-full h-60 select-none overflow-visible"
          >
            <defs>
              <linearGradient id="cpuAreaGrad" x1="0" x2="0" y1="0" y2="1">
                <stop offset="0%" stopColor="#f97316" stopOpacity="0.24" />
                <stop offset="100%" stopColor="#f97316" stopOpacity="0.01" />
              </linearGradient>
            </defs>

            {cpuTicks.map((val, i) => {
              const y = getCpuY(val);
              return (
                <g key={i}>
                  <line
                    x1={padL}
                    x2={svgW - padR}
                    y1={y}
                    y2={y}
                    stroke="currentColor"
                    strokeDasharray={i === 0 ? undefined : '2 4'}
                    className="text-zinc-200 dark:text-zinc-800/80"
                  />
                  <text
                    x={padL - 8}
                    y={y + 3}
                    textAnchor="end"
                    className="fill-zinc-400 dark:fill-zinc-500 text-[10px] font-mono tabular-nums"
                  >
                    {val.toFixed(1)}c
                  </text>
                </g>
              );
            })}

            {showCpu && (
              <>
                <path d={cpuArea} fill="url(#cpuAreaGrad)" />
                <path
                  d={cpuPath}
                  fill="none"
                  stroke="#f97316"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </>
            )}

            {showMem && (
              <path
                d={memPath}
                fill="none"
                stroke="#0ea5e9"
                strokeWidth="1.75"
                strokeDasharray="4 3"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}

            {hoverIdx !== null && (
              <g>
                <line
                  x1={getX(hoverIdx)}
                  x2={getX(hoverIdx)}
                  y1={padT}
                  y2={padT + plotH}
                  stroke="currentColor"
                  className="text-zinc-300 dark:text-zinc-700"
                />
                {showCpu && (
                  <circle
                    cx={getX(hoverIdx)}
                    cy={getCpuY(points[hoverIdx].cpuCores)}
                    r={4}
                    className="fill-orange-500 stroke-white dark:stroke-zinc-950"
                    strokeWidth={2}
                  />
                )}
                {showMem && (
                  <circle
                    cx={getX(hoverIdx)}
                    cy={getMemY(points[hoverIdx].memoryGb)}
                    r={4}
                    className="fill-sky-500 stroke-white dark:stroke-zinc-950"
                    strokeWidth={2}
                  />
                )}
              </g>
            )}

            {points.map((p, i) => {
              const x = getX(i);
              const sliceW = plotW / Math.max(points.length - 1, 1);
              const showTick =
                points.length <= 8 || i % 2 === 0 || i === points.length - 1;
              return (
                <g
                  key={`${p.label}-${i}`}
                  onMouseEnter={() => setHoverIdx(i)}
                  onMouseLeave={() => setHoverIdx(null)}
                  className="cursor-crosshair"
                >
                  <rect
                    x={x - sliceW / 2}
                    y={padT}
                    width={sliceW}
                    height={plotH}
                    fill="transparent"
                  />
                  {showTick && (
                    <text
                      x={x}
                      y={svgH - 6}
                      textAnchor="middle"
                      className={`text-[10px] font-mono tabular-nums ${
                        hoverIdx === i
                          ? 'fill-zinc-900 dark:fill-zinc-100 font-semibold'
                          : 'fill-zinc-400 dark:fill-zinc-500'
                      }`}
                    >
                      {p.label}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>
        </div>
      )}
    </div>
  );
}

export function BuildHistoryBarStrip({
  builds,
  onSelectCommit,
}: {
  builds: BuildBar[];
  onSelectCommit?: (commit: string) => void;
}) {
  const [hoverId, setHoverId] = useState<string | null>(null);
  const active = builds.find((b) => b.id === hoverId);
  const succeeded = builds.filter((b) => b.status === 'success').length;
  const pct = Math.round((succeeded / Math.max(builds.length, 1)) * 100);

  return (
    <div className="flex flex-col items-end gap-1.5">
      <div className="flex items-baseline gap-2">
        <span className="text-xl font-semibold font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
          {pct}%
        </span>
        <span className="text-xs text-zinc-500 dark:text-zinc-400">
          succeeded (last {builds.length} builds)
        </span>
      </div>
      <div className="flex items-center gap-1">
        {builds.map((b) => {
          const color =
            b.status === 'success'
              ? 'bg-emerald-500'
              : b.status === 'building'
                ? 'bg-orange-500'
                : b.status === 'blocked'
                  ? 'bg-amber-500'
                  : 'bg-rose-500';
          return (
            <button
              key={b.id}
              type="button"
              onMouseEnter={() => setHoverId(b.id)}
              onMouseLeave={() => setHoverId(null)}
              onClick={() => onSelectCommit?.(b.commit)}
              aria-label={`${b.commit} ${b.status}`}
              className={`h-5 w-2 rounded-xs transition-transform ${color} ${hoverId === b.id ? 'scale-y-125' : 'opacity-85 hover:opacity-100'}`}
            />
          );
        })}
      </div>
      <div className="h-4 text-[11px] font-mono tabular-nums text-zinc-500 dark:text-zinc-400">
        {active
          ? `${active.commit} · ${active.status} · ${active.duration}`
          : 'oldest → latest'}
      </div>
    </div>
  );
}

export function ProjectContainerCharts({
  series,
  labelA,
  labelB,
}: {
  series: ReplicaPoint[];
  labelA: string;
  labelB: string;
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const svgW = 640;
  const svgH = 150;
  const padL = 34;
  const padR = 12;
  const padT = 12;
  const padB = 22;
  const plotW = svgW - padL - padR;
  const plotH = svgH - padT - padB;

  const maxCpu = Math.max(...series.map((p) => Math.max(p.cpuA, p.cpuB)), 15);
  const maxMem = Math.max(...series.map((p) => Math.max(p.memA, p.memB)), 150);

  const getX = (i: number) =>
    padL + (i / Math.max(series.length - 1, 1)) * plotW;
  const getCpuY = (v: number) =>
    padT + plotH - (Math.min(v, maxCpu) / maxCpu) * plotH;
  const getMemY = (v: number) =>
    padT + plotH - (Math.min(v, maxMem) / maxMem) * plotH;

  const active =
    hoverIdx !== null && series[hoverIdx]
      ? series[hoverIdx]
      : series[series.length - 1];

  if (series.length === 0 || !active) {
    return (
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {[labelA, labelB].map((label) => (
          <div
            key={label}
            className="p-5 rounded-lg border border-dashed border-zinc-200 dark:border-zinc-800/80 flex items-center justify-center h-36 text-sm text-zinc-500 dark:text-zinc-400"
          >
            No container metrics yet
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
      {/* CPU Share Chart */}
      <div className="p-5 rounded-lg border border-zinc-200 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/40">
        <div className="flex items-center justify-between mb-3">
          <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
            CPU, as a share of a core
          </div>
          <div className="text-xs font-mono tabular-nums text-orange-600 dark:text-orange-400">
            {active.label} · {active.cpuA.toFixed(1)}% / {active.cpuB.toFixed(1)}%
          </div>
        </div>
        <svg
          viewBox={`0 0 ${svgW} ${svgH}`}
          className="w-full h-36 overflow-visible select-none"
        >
          {[0, 0.25, 0.5, 0.75, 1].map((f) => {
            const tick = maxCpu * f;
            return (
              <g key={f}>
                <line
                  x1={padL}
                  x2={svgW - padR}
                  y1={getCpuY(tick)}
                  y2={getCpuY(tick)}
                  stroke="currentColor"
                  strokeDasharray="2 4"
                  className="text-zinc-200 dark:text-zinc-800"
                />
                <text
                  x={padL - 6}
                  y={getCpuY(tick) + 3}
                  textAnchor="end"
                  className="fill-zinc-400 text-[10px] font-mono tabular-nums"
                >
                  {tick.toFixed(tick < 10 ? 1 : 0)}%
                </text>
              </g>
            );
          })}
          <path
            d={series
              .map(
                (p, i) =>
                  `${i === 0 ? 'M' : 'L'} ${getX(i)} ${getCpuY(p.cpuA)}`,
              )
              .join(' ')}
            fill="none"
            stroke="#f97316"
            strokeWidth="2"
          />
          <path
            d={series
              .map(
                (p, i) =>
                  `${i === 0 ? 'M' : 'L'} ${getX(i)} ${getCpuY(p.cpuB)}`,
              )
              .join(' ')}
            fill="none"
            stroke="#0ea5e9"
            strokeWidth="1.5"
            strokeDasharray="3 3"
          />
          {series.map((p, i) => (
            <rect
              key={p.label}
              x={getX(i) - plotW / Math.max(series.length, 1) / 2}
              y={padT}
              width={plotW / Math.max(series.length, 1)}
              height={plotH}
              fill="transparent"
              className="cursor-crosshair"
              onMouseEnter={() => setHoverIdx(i)}
              onMouseLeave={() => setHoverIdx(null)}
            />
          ))}
        </svg>
        <div className="mt-2 flex flex-wrap items-center gap-4 text-[11px] font-mono text-zinc-500 dark:text-zinc-400 tabular-nums">
          <span className="flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-xs bg-orange-500" />
            <span>{labelA}</span>
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-xs bg-sky-500" />
            <span>{labelB}</span>
          </span>
        </div>
      </div>

      {/* Memory Chart */}
      <div className="p-5 rounded-lg border border-zinc-200 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/40">
        <div className="flex items-center justify-between mb-3">
          <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
            Memory footprint (MB)
          </div>
          <div className="text-xs font-mono tabular-nums text-orange-600 dark:text-orange-400">
            {active.label} · {active.memA} MB / {active.memB} MB
          </div>
        </div>
        <svg
          viewBox={`0 0 ${svgW} ${svgH}`}
          className="w-full h-36 overflow-visible select-none"
        >
          {[0, 0.25, 0.5, 0.75, 1].map((f) => {
            const tick = maxMem * f;
            return (
              <g key={f}>
                <line
                  x1={padL}
                  x2={svgW - padR}
                  y1={getMemY(tick)}
                  y2={getMemY(tick)}
                  stroke="currentColor"
                  strokeDasharray="2 4"
                  className="text-zinc-200 dark:text-zinc-800"
                />
                <text
                  x={padL - 6}
                  y={getMemY(tick) + 3}
                  textAnchor="end"
                  className="fill-zinc-400 text-[10px] font-mono tabular-nums"
                >
                  {Math.round(tick)}
                </text>
              </g>
            );
          })}
          <path
            d={`${series
              .map((p, i) => `${i === 0 ? 'M' : 'L'} ${getX(i)} ${getMemY(p.memB)}`)
              .join(' ')} L ${getX(series.length - 1)} ${padT + plotH} L ${padL} ${padT + plotH} Z`}
            fill="#f97316"
            fillOpacity="0.1"
          />
          <path
            d={series
              .map((p, i) => `${i === 0 ? 'M' : 'L'} ${getX(i)} ${getMemY(p.memB)}`)
              .join(' ')}
            fill="none"
            stroke="#f97316"
            strokeWidth="2"
          />
          <path
            d={series
              .map((p, i) => `${i === 0 ? 'M' : 'L'} ${getX(i)} ${getMemY(p.memA)}`)
              .join(' ')}
            fill="none"
            stroke="#0ea5e9"
            strokeWidth="1.5"
          />
          {series.map((p, i) => (
            <rect
              key={p.label}
              x={getX(i) - plotW / Math.max(series.length, 1) / 2}
              y={padT}
              width={plotW / Math.max(series.length, 1)}
              height={plotH}
              fill="transparent"
              className="cursor-crosshair"
              onMouseEnter={() => setHoverIdx(i)}
              onMouseLeave={() => setHoverIdx(null)}
            />
          ))}
        </svg>
        <div className="mt-2 flex flex-wrap items-center gap-4 text-[11px] font-mono text-zinc-500 dark:text-zinc-400 tabular-nums">
          <span className="flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-xs bg-sky-500" />
            <span>Active replica: {active.memA} MB</span>
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-xs bg-orange-500" />
            <span>Standby replica: {active.memB} MB</span>
          </span>
        </div>
      </div>
    </div>
  );
}

export function ActivityHistogramChart({
  countsByDay,
}: {
  countsByDay: ActivityDay[];
}) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(
    ...countsByDay.map((d) => d.deployments + d.domains + d.database),
    4,
  );
  const svgW = 640;
  const svgH = 120;
  const padL = 24;
  const padB = 20;
  const plotW = svgW - padL - 12;
  const plotH = svgH - padB - 10;
  const slotW = plotW / Math.max(countsByDay.length, 1);
  const barW = Math.min(22, slotW * 0.6);

  return (
    <div className="relative">
      <svg
        viewBox={`0 0 ${svgW} ${svgH}`}
        className="w-full h-32 select-none overflow-visible"
      >
        {countsByDay.map((d, i) => {
          const x = padL + i * slotW + slotW / 2 - barW / 2;
          const total = d.deployments + d.domains + d.database;
          const h = Math.max(2, (total / max) * plotH);
          const y = 10 + plotH - h;
          return (
            <g
              key={d.day}
              onMouseEnter={() => setHover(i)}
              onMouseLeave={() => setHover(null)}
              className="cursor-pointer"
            >
              <rect
                x={x}
                y={y}
                width={barW}
                height={h}
                rx={2}
                className={hover === i ? 'fill-orange-500' : 'fill-orange-500/70'}
              />
              <text
                x={x + barW / 2}
                y={svgH - 4}
                textAnchor="middle"
                className="fill-zinc-400 text-[10px] font-mono tabular-nums"
              >
                {d.day}
              </text>
            </g>
          );
        })}
      </svg>
      {hover !== null && (
        <div className="mt-1 text-xs font-mono tabular-nums text-zinc-500 dark:text-zinc-400">
          {countsByDay[hover].day}:{' '}
          {countsByDay[hover].deployments} deploy ·{' '}
          {countsByDay[hover].domains} domain ·{' '}
          {countsByDay[hover].database} database events
        </div>
      )}
    </div>
  );
}

export function EmailVolumeChart({ days }: { days: EmailDay[] }) {
  const max = Math.max(...days.map((d) => d.sent), 10);

  return (
    <div className="flex items-end gap-2 h-24 pt-2">
      {days.map((d) => (
        <div key={d.label} className="flex-1 flex flex-col items-center gap-1.5">
          <div className="w-full bg-zinc-100 dark:bg-zinc-900 rounded-xs h-16 flex items-end overflow-hidden">
            <div
              className="w-full bg-orange-500/80 rounded-xs transition-all"
              style={{
                height: `${Math.max(d.sent > 0 ? 10 : 0, (d.sent / max) * 100)}%`,
              }}
            />
          </div>
          <span className="text-[10px] font-mono text-zinc-400">{d.label}</span>
        </div>
      ))}
    </div>
  );
}

export function LogLevelChart({ counts }: { counts: LevelCounts }) {
  const items = [
    { label: 'debug', val: counts.debug, color: 'bg-zinc-400' },
    { label: 'info', val: counts.info, color: 'bg-sky-500' },
    { label: 'warn', val: counts.warn, color: 'bg-amber-500' },
    { label: 'error', val: counts.error, color: 'bg-rose-500' },
    { label: 'fatal', val: counts.fatal, color: 'bg-rose-700' },
  ];
  const max = Math.max(...items.map((i) => i.val), 1);

  return (
    <div className="grid grid-cols-5 gap-3">
      {items.map((item) => (
        <div key={item.label} className="space-y-1.5">
          <div className="flex items-center justify-between text-xs">
            <span className="font-mono text-zinc-500 dark:text-zinc-400">
              {item.label}
            </span>
            <span className="font-mono tabular-nums font-semibold text-zinc-900 dark:text-zinc-100">
              {item.val}
            </span>
          </div>
          <div className="h-1.5 w-full rounded-full bg-zinc-100 dark:bg-zinc-800 overflow-hidden">
            <div
              className={`h-full rounded-full ${item.color}`}
              style={{
                width: `${item.val > 0 ? Math.max(8, (item.val / max) * 100) : 0}%`,
              }}
            />
          </div>
        </div>
      ))}
    </div>
  );
}
