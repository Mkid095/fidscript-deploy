'use client';

import * as React from 'react';
import { Pause, Play, Search } from 'lucide-react';

import {
  StorageCompositionChart,
  TelemetryLineChart,
} from '@/components/design/charts';
import { ScrollArea, formatBytesFromKb } from '@/components/design/ui';
import { toStorageSegments } from '@/components/system/storage-segments';
import { browserApi } from '@/lib/api/browser';
import {
  reclaimSpaceAction,
} from '@/app/(platform)/system/actions';
import { useToast } from '@/components/ui/toast';
import {
  containerLogTail,
  restartContainer,
} from '@/lib/api/containers-client';
import type {
  ContainerStat,
  SpaceReport,
  SystemState,
} from '@/lib/api/metrics';
import type {
  ContainerMetric,
  TelemetryPoint,
  TimeWindow,
} from '@/lib/design/types';

/**
 * The System screen's live half, in the new design: the host resource
 * strip, the telemetry chart, the storage breakdown with the hands on it,
 * and the container matrix.
 *
 * Everything it shows is re-read from the daemon every five seconds while
 * the toggle says live; a failed read keeps the last good numbers, and a
 * session that may not see the machine at all stands down quietly.
 */
export interface SystemLiveData {
  machine: { cpuCores: number; memoryTotalBytes: number } | null;
  /** The host's CPU, the last hour, one point a minute. */
  cpuSeries: TelemetryPoint[];
  initialSpace: SpaceReport | null;
  initialContainers: ContainerStat[];
}

const POLL_MS = 5_000;
const MB = 1024 ** 2;
const GB = 1024 ** 3;

interface DesignContainer {
  name: string;
  image: string;
  status: string;
  memoryMb: number;
  cpuPct: number;
  diskKb: number;
  networkMb: number;
  health: ContainerStat['health'];
  restarts: number;
  oomKilled: boolean;
  running: boolean;
  startedAt: string;
  faulty: boolean;
}

function toDesignContainers(stats: ContainerStat[]): DesignContainer[] {
  return stats.map((c) => ({
    name: c.name,
    image: c.image,
    status: c.status,
    memoryMb: c.memoryBytes / MB,
    cpuPct: c.cpuPercent,
    diskKb: (c.diskBytes ?? 0) / 1024,
    networkMb: c.networkBytes / MB,
    health: c.health ?? 'none',
    restarts: c.restarts ?? 0,
    oomKilled: c.oomKilled ?? false,
    running: c.running ?? false,
    startedAt: c.startedAt ?? '',
    faulty: c.faulty ?? false,
  }));
}

export function SystemLive({ data }: { data: SystemLiveData }) {
  const toast = useToast();
  const [live, setLive] = React.useState(true);
  const [lastUpdatedSec, setLastUpdatedSec] = React.useState(0);
  const [space, setSpace] = React.useState(data.initialSpace);
  const [containers, setContainers] = React.useState<DesignContainer[]>(() =>
    toDesignContainers(data.initialContainers),
  );
  const [windowRange, setWindowRange] = React.useState<TimeWindow>('1h');
  const [showCpu, setShowCpu] = React.useState(true);
  const [metric, setMetric] = React.useState<ContainerMetric>('memoryMb');
  const [containerSearch, setContainerSearch] = React.useState('');
  const [deepCleanConfirm, setDeepCleanConfirm] = React.useState(false);
  const [working, setWorking] = React.useState(false);
  // The container whose log tail is open, and what it says.
  const [logView, setLogView] = React.useState<string | null>(null);
  const [logLines, setLogLines] = React.useState<string[]>([]);
  const [logLoading, setLogLoading] = React.useState(false);
  const [restartName, setRestartName] = React.useState<string | null>(null);

  // The machine, re-read every five seconds.
  React.useEffect(() => {
    if (!live) return;
    let cancelled = false;

    const tick = async () => {
      const results = await Promise.all([
        browserApi.get<SystemState>('/system/containers').catch(() => null),
        browserApi.get<SpaceReport>('/system/space').catch(() => null),
      ]);
      if (cancelled) return;
      if (results[0]?.containers)
        setContainers(toDesignContainers(results[0].containers));
      if (results[1]) setSpace(results[1]);
      setLastUpdatedSec(0);
    };

    void tick();
    const poll = setInterval(tick, POLL_MS);
    const ticker = setInterval(() => setLastUpdatedSec((s) => s + 1), 1000);
    return () => {
      cancelled = true;
      clearInterval(poll);
      clearInterval(ticker);
    };
  }, [live]);

  const machineVisible =
    space !== null || data.initialContainers.length > 0 ||
    data.initialSpace !== null;

  const memUsedBytes = containers.reduce((sum, c) => sum + c.memoryMb * MB, 0);
  const memUsedPct =
    data.machine && data.machine.memoryTotalBytes > 0
      ? Math.round((memUsedBytes / data.machine.memoryTotalBytes) * 100)
      : null;

  const totalNetworkMb = containers.reduce((sum, c) => sum + c.networkMb, 0);
  const faultyCount = containers.filter((c) => c.faulty).length;

  const usedDiskGb = space ? space.disk.used / GB : null;
  const totalDiskGb = space ? space.disk.total / GB : null;
  const diskUsedPct = space ? Math.round(space.disk.usedPercent) : null;

  const reclaimableGb = space
    ? (space.docker.images.reclaimable +
        space.docker.buildCache.reclaimable +
        space.docker.containers.reclaimable +
        space.docker.volumes.reclaimable) / GB
    : 0;
  const buildCacheGb = space ? space.docker.buildCache.total / GB : 0;

  const segments = space ? toStorageSegments(space) : null;

  // The chart's points: the hour the server read, sliced by the window.
  const points =
    windowRange === '15m' ? data.cpuSeries.slice(-15) : data.cpuSeries;
  const maxCores =
    data.machine && data.machine.cpuCores > 0
      ? data.machine.cpuCores
      : Math.max(...data.cpuSeries.map((p) => p.cpuCores), 1);

  const reclaim = async (mode: 'safe' | 'deep') => {
    setWorking(true);
    const result = await reclaimSpaceAction(mode);
    setWorking(false);
    if (result.error) {
      toast.error('The sweep did not finish', result.error);
      return;
    }
    const freed = result.reclaimedBytes ?? 0;
    if (freed > 0) {
      toast.success(`Freed ${formatBytes(freed)}`, 'The sweep ran; the space is back.');
    } else {
      toast.info(
        'Nothing was reclaimable',
        'The daemon found no dangling images or stopped containers. What is on the disk is data, not waste.',
      );
    }
    // The report is cached on the server for five seconds; give it a read.
    setTimeout(async () => {
      const next = await browserApi.get<SpaceReport>('/system/space').catch(() => null);
      if (next) setSpace(next);
    }, 5_000);
  };

  const faults = containers.filter((c) => c.faulty);

  const openLogs = async (name: string) => {
    setLogView(name);
    setLogLoading(true);
    const res = await containerLogTail(name, 40);
    setLogLines(res.ok ? res.lines : res.error ? [`(no log: ${res.error})`] : []);
    setLogLoading(false);
  };

  const doRestart = async (name: string) => {
    setRestartName(name);
    const res = await restartContainer(name);
    setRestartName(null);
    if (res.ok) {
      toast.success(`Restarted ${name}`, 'The daemon is bringing it back up; the next poll shows its state.');
    } else {
      toast.error(`Could not restart ${name}`, res.error);
    }
  };

  const ranked = React.useMemo(() => {
    const q = containerSearch.trim().toLowerCase();
    return [...containers]
      .filter((c) => !q || c.name.toLowerCase().includes(q))
      .sort((a, b) => valueFor(b, metric) - valueFor(a, metric));
  }, [containers, metric, containerSearch]);

  const topValue = React.useMemo(
    () => Math.max(...ranked.map((c) => valueFor(c, metric)), 1),
    [ranked, metric],
  );

  if (!machineVisible) {
    return (
      <p className="rounded-lg border border-dashed border-zinc-200 p-6 text-sm text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
        This session may not see the machine. Ask an operator for access,
        or open the machine from the platform as the operator.
      </p>
    );
  }

  return (
    <div className="space-y-8">
      {/* A container the daemon says is not right — the operator must not
          have to find these. They float above the machine strip. */}
      {faults.length > 0 ? (
        <div className="rounded-lg border border-rose-300 bg-rose-50 p-4 dark:border-rose-900/60 dark:bg-rose-950/30">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-rose-700 dark:text-rose-300">
                {faults.length} container{faults.length === 1 ? '' : 's'} need
                attention
              </h2>
              <p className="mt-0.5 text-xs text-rose-600/80 dark:text-rose-300/70">
                Down, failing its healthcheck, OOM-killed, or restarted more
                than twice. The watcher retries a stop for five minutes
                before touching it again.
              </p>
            </div>
          </div>
          <ul className="mt-3 space-y-1.5">
            {faults.map((c) => (
              <li
                key={`fault-${c.name}`}
                className="flex flex-wrap items-center justify-between gap-2 text-xs"
              >
                <span className="font-mono text-rose-700 dark:text-rose-300">
                  {c.name}
                </span>
                <span className="text-rose-500/90 dark:text-rose-300/70">
                  {c.health} · {c.restarts} restarts
                  {c.oomKilled ? ' · OOM-killed' : ''}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {/* The host strip */}
      <div className="grid grid-cols-1 divide-y divide-zinc-200 border border-zinc-200 rounded-lg bg-white sm:grid-cols-2 sm:divide-x sm:divide-y-0 dark:border-zinc-800/80 dark:bg-zinc-900/40 dark:divide-zinc-800/80">
        <div className="p-5">
          <div className="flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400">
            <span>Memory</span>
            {memUsedPct !== null ? (
              <span className="font-mono tabular-nums">{memUsedPct}% used</span>
            ) : null}
          </div>
          <div className="mt-2 text-xl font-semibold font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
            {(memUsedBytes / GB).toFixed(1)}{' '}
            <span className="text-xs font-normal text-zinc-500">
              / {data.machine ? (data.machine.memoryTotalBytes / GB).toFixed(1) : '—'} GB
            </span>
          </div>
          <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-800">
            <div
              className="h-full rounded-full bg-orange-500 transition-all"
              style={{ width: `${Math.min(100, memUsedPct ?? 0)}%` }}
            />
          </div>
        </div>

        <div className="p-5">
          <div className="flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400">
            <span>Root Disk</span>
            {diskUsedPct !== null ? (
              <span
                className={`font-mono tabular-nums font-medium ${
                  diskUsedPct >= 85
                    ? 'text-rose-600 dark:text-rose-400'
                    : 'text-emerald-600 dark:text-emerald-400'
                }`}
              >
                {diskUsedPct}% used
              </span>
            ) : null}
          </div>
          <div className="mt-2 text-xl font-semibold font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
            {usedDiskGb !== null ? usedDiskGb.toFixed(1) : '—'}{' '}
            <span className="text-xs font-normal text-zinc-500">
              / {totalDiskGb?.toFixed(0) ?? '—'} GB
            </span>
          </div>
          <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-800">
            <div
              className={`h-full rounded-full transition-all ${
                (diskUsedPct ?? 0) >= 85 ? 'bg-rose-500' : 'bg-emerald-500'
              }`}
              style={{ width: `${Math.min(100, diskUsedPct ?? 0)}%` }}
            />
          </div>
        </div>

        <div className="p-5">
          <div className="flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400">
            <span>CPU Load</span>
            {data.machine ? (
              <span className="font-mono tabular-nums">
                {data.machine.cpuCores} cores
              </span>
            ) : null}
          </div>
          <div className="mt-2 text-xl font-semibold font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
            {points.length > 0 ? points[points.length - 1].cpuCores.toFixed(2) : '—'}{' '}
            <span className="text-xs font-normal text-zinc-500">cores</span>
          </div>
          <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-800">
            <div
              className="h-full rounded-full bg-orange-500 transition-all"
              style={{
                width: `${Math.min(100, ((points[points.length - 1]?.cpuCores ?? 0) / Math.max(maxCores, 0.001)) * 100)}%`,
              }}
            />
          </div>
        </div>

        <div className="p-5">
          <div className="flex items-center justify-between text-xs text-zinc-500 dark:text-zinc-400">
            <span>Running Fleet</span>
            <span
              className={`font-medium ${
                faultyCount > 0
                  ? 'text-rose-600 dark:text-rose-400'
                  : 'text-emerald-600 dark:text-emerald-400'
              }`}
            >
              {faultyCount > 0 ? `${faultyCount} faulty` : 'Nominal'}
            </span>
          </div>
          <div className="mt-2 text-xl font-semibold font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
            {containers.length}{' '}
            <span className="text-xs font-normal text-zinc-500">containers</span>
          </div>
          <div className="mt-2 font-mono text-xs tabular-nums text-zinc-500 dark:text-zinc-400">
            {totalNetworkMb.toFixed(1)} MB carried since start
          </div>
        </div>
      </div>

      {/* The telemetry */}
      <section className="rounded-lg border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-zinc-900/40">
        <div className="mb-4 flex items-center justify-between gap-4">
          <span />
          <button
            onClick={() => setLive((v) => !v)}
            className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            {live ? (
              <Pause className="h-3.5 w-3.5 text-orange-500" />
            ) : (
              <Play className="h-3.5 w-3.5" />
            )}
            <span className="tabular-nums">
              {live ? `Updated ${lastUpdatedSec}s ago` : 'Paused'}
            </span>
          </button>
        </div>
        <TelemetryLineChart
          points={points}
          windowRange={windowRange}
          onWindowChange={setWindowRange}
          windows={['15m', '1h']}
          showCpu={showCpu}
          showMem={false}
          onToggleCpu={() => setShowCpu((v) => !v)}
          onToggleMem={() => {}}
          maxCores={maxCores}
          maxMemGb={1}
        />
      </section>

      {/* Storage and the hands on it */}
      {segments ? (
        <section className="space-y-6 rounded-lg border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-zinc-900/40">
          <StorageCompositionChart
            segments={segments.segments}
            totalGb={segments.totalGb}
          />

          <div className="flex flex-wrap items-center justify-between gap-4 border-t border-zinc-200 pt-4 dark:border-zinc-800/80">
            <div className="max-w-2xl">
              <div className="text-xs font-medium tabular-nums text-zinc-900 dark:text-zinc-100">
                {reclaimableGb.toFixed(1)} GB reclaimable now ·{' '}
                {buildCacheGb.toFixed(1)} GB in build cache
              </div>
              <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                Reclaim runs a safe sweep (dangling images, stopped
                containers, unused networks, unreferenced build cache). Deep
                clean also clears the whole build cache and unused images.
                Volumes and running containers are never touched.
              </p>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              {deepCleanConfirm ? (
                <>
                  <button
                    onClick={() => void reclaim('deep')}
                    disabled={working}
                    className="whitespace-nowrap rounded-md bg-rose-600 px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-rose-700 disabled:opacity-50"
                  >
                    Confirm deep clean
                  </button>
                  <button
                    onClick={() => setDeepCleanConfirm(false)}
                    className="whitespace-nowrap rounded-md border border-zinc-200 px-3 py-2 text-xs font-medium text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-800"
                  >
                    Cancel
                  </button>
                </>
              ) : (
                <>
                  <button
                    onClick={() => setDeepCleanConfirm(true)}
                    className="whitespace-nowrap rounded-md border border-zinc-200 bg-white px-3.5 py-2 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
                  >
                    Deep clean
                  </button>
                  <button
                    onClick={() => void reclaim('safe')}
                    disabled={working}
                    className="whitespace-nowrap rounded-md bg-zinc-900 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-zinc-200"
                  >
                    {working ? 'Working…' : 'Reclaim space'}
                  </button>
                </>
              )}
            </div>
          </div>
        </section>
      ) : null}

      {/* The container matrix */}
      <section className="overflow-hidden rounded-lg border border-zinc-200 bg-white dark:border-zinc-800/80 dark:bg-zinc-900/40">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-zinc-200 px-6 py-4 dark:border-zinc-800/80">
          <div>
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Container telemetry matrix
            </h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              Compare memory, CPU share, writable disk layer, and carried
              network traffic
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="relative">
              <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
              <input
                type="text"
                value={containerSearch}
                onChange={(e) => setContainerSearch(e.target.value)}
                placeholder="Filter container…"
                className="w-44 rounded-md border border-zinc-200 bg-zinc-50 py-1.5 pr-3 pl-8 text-xs text-zinc-900 placeholder:text-zinc-400 focus:outline-none focus:ring-2 focus:ring-orange-500/40 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
              />
            </div>

            <div className="flex items-center gap-1 rounded-lg border border-zinc-200 bg-zinc-100 p-0.5 dark:border-zinc-800 dark:bg-zinc-900">
              {(
                [
                  { id: 'memoryMb', label: 'Memory' },
                  { id: 'cpuPct', label: 'CPU %' },
                  { id: 'diskKb', label: 'Disk Layer' },
                  { id: 'networkMb', label: 'Network' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  onClick={() => setMetric(tab.id)}
                  className={`whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                    metric === tab.id
                      ? 'bg-white text-zinc-900 shadow-xs dark:bg-zinc-800 dark:text-zinc-100'
                      : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <ScrollArea className="max-h-[420px]">
          <table className="w-full border-collapse text-left">
            <thead className="sticky top-0 z-10 bg-white backdrop-blur-xs dark:bg-zinc-950/95">
              <tr className="border-b border-zinc-200 text-[11px] font-medium text-zinc-500 dark:border-zinc-800/80 dark:text-zinc-400">
                <th className="px-6 py-2.5">Container</th>
                <th className="w-56 px-4 py-2.5">Relative distribution</th>
                <th className="px-4 py-2.5 text-right">Memory</th>
                <th className="px-4 py-2.5 text-right">CPU share</th>
                <th className="px-4 py-2.5 text-right">Disk layer</th>
                <th className="px-4 py-2.5 text-right">Network I/O</th>
                <th className="px-4 py-2.5 text-right">Health</th>
                <th className="px-4 py-2.5 text-right">Restarts</th>
                <th className="px-6 py-2.5 text-right">State</th>
                <th className="px-6 py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-200 text-xs dark:divide-zinc-800/80">
              {ranked.length === 0 ? (
                <tr>
                  <td
                    colSpan={9}
                    className="py-10 text-center text-zinc-500 dark:text-zinc-400"
                  >
                    {containers.length === 0
                      ? 'Nothing is running on the machine.'
                      : 'No container matches the filter.'}
                  </td>
                </tr>
              ) : (
                ranked.map((c) => {
                  const value = valueFor(c, metric);
                  const active = `text-zinc-900 font-semibold dark:text-zinc-100`;
                  const quiet = 'text-zinc-500 dark:text-zinc-400';
                  const healthColor =
                    c.health === 'healthy' || c.health === 'none'
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : c.health === 'starting'
                        ? 'text-amber-600 dark:text-amber-400'
                        : 'text-rose-600 dark:text-rose-400';
                  return (
                    <tr
                      key={c.name}
                      className={`h-10 transition-colors hover:bg-zinc-50 dark:hover:bg-zinc-900/70 ${
                        c.faulty ? 'bg-rose-50/60 dark:bg-rose-950/20' : ''
                      }`}
                    >
                      <td className="max-w-[200px] truncate px-6 font-mono text-zinc-900 dark:text-zinc-100">
                        {c.name}
                      </td>
                      <td className="px-4">
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-800">
                          <div
                            className="h-full rounded-full bg-orange-500 transition-all"
                            style={{
                              width: `${Math.max(2, (value / topValue) * 100)}%`,
                            }}
                          />
                        </div>
                      </td>
                      <td className={`px-4 text-right font-mono tabular-nums ${metric === 'memoryMb' ? active : quiet}`}>
                        {Math.round(c.memoryMb)} MB
                      </td>
                      <td className={`px-4 text-right font-mono tabular-nums ${metric === 'cpuPct' ? active : quiet}`}>
                        {c.cpuPct.toFixed(1)}%
                      </td>
                      <td className={`px-4 text-right font-mono tabular-nums ${metric === 'diskKb' ? active : quiet}`}>
                        {formatBytesFromKb(c.diskKb)}
                      </td>
                      <td className={`px-4 text-right font-mono tabular-nums ${metric === 'networkMb' ? active : quiet}`}>
                        {c.networkMb.toLocaleString('en-US', {
                          minimumFractionDigits: 1,
                          maximumFractionDigits: 1,
                        })}{' '}
                        MB
                      </td>
                      <td className={`px-4 text-right font-medium ${healthColor}`}>
                        {c.health === 'none' ? '—' : c.health}
                      </td>
                      <td
                        className={`px-4 text-right font-mono tabular-nums ${
                          c.restarts >= 3 ? 'text-rose-600 dark:text-rose-400' : quiet
                        }`}
                      >
                        {c.restarts}
                        {c.oomKilled ? ' · OOM' : ''}
                      </td>
                      <td
                        className={`px-4 text-right font-medium ${
                          c.status.toLowerCase().includes('up')
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-amber-600 dark:text-amber-400'
                        }`}
                      >
                        {c.status.split(' ')[0]}
                      </td>
                      <td className="px-6 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => void openLogs(c.name)}
                            className="whitespace-nowrap rounded-md border border-zinc-200 px-2 py-1 text-[11px] font-medium text-zinc-600 transition-colors hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                          >
                            Logs
                          </button>
                          <button
                            type="button"
                            disabled={restartName === c.name}
                            onClick={() => void doRestart(c.name)}
                            className="whitespace-nowrap rounded-md border border-zinc-300 px-2 py-1 text-[11px] font-medium text-zinc-700 transition-colors hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-600 dark:text-zinc-200 dark:hover:bg-zinc-800"
                          >
                            {restartName === c.name ? 'Restarting…' : 'Restart'}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </ScrollArea>

        {/* The log tail of the container the operator opened — the last
            words, so the failure can be read before it is restarted. */}
        {logView ? (
          <div className="border-t border-zinc-200 dark:border-zinc-800/80">
            <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-3">
              <span className="font-mono text-xs text-zinc-700 dark:text-zinc-300">
                {logView} — last {logLines.length} lines
              </span>
              <button
                type="button"
                onClick={() => {
                  setLogView(null);
                  setLogLines([]);
                }}
                className="rounded-md border border-zinc-200 px-2.5 py-1 text-xs font-medium text-zinc-600 transition-colors hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                Close
              </button>
            </div>
            <div className="max-h-72 overflow-y-auto bg-zinc-950 px-6 py-3">
              {logLoading ? (
                <p className="text-xs text-zinc-500">Reading…</p>
              ) : logLines.length === 0 ? (
                <p className="text-xs text-zinc-500">Nothing in the tail.</p>
              ) : (
                <pre className="whitespace-pre-wrap font-mono text-[11px] leading-relaxed text-zinc-300">
                  {logLines.join('\n')}
                </pre>
              )}
            </div>
          </div>
        ) : null}
      </section>
    </div>
  );
}

function valueFor(c: DesignContainer, metric: ContainerMetric): number {
  return c[metric];
}

function formatBytes(bytes: number): string {
  if (bytes >= GB) return `${(bytes / GB).toFixed(1)} GB`;
  if (bytes >= MB) return `${(bytes / MB).toFixed(0)} MB`;
  return `${bytes} B`;
}
