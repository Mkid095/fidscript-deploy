'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { ArrowUpRight, Pause, Play } from 'lucide-react';

import {
  DeploymentVelocityChart,
  MiniSparkline,
  StorageCompositionChart,
} from '@/components/design/charts';
import { ScrollArea, StatusLabel } from '@/components/design/ui';
import {
  STATUS_LABEL,
  DeploymentSlideOver,
} from '@/components/deployment/deployment-slide-over';
import { toStorageSegments } from '@/components/system/storage-segments';
import { browserApi } from '@/lib/api/browser';
import type {
  ContainerStat,
  SpaceReport,
  SystemState,
} from '@/lib/api/metrics';
import type { Deployment } from '@/lib/api/resources';
import type { VelocityPoint, DeployStatus } from '@/lib/design/types';

/**
 * The overview's live section, in the new design.
 *
 * What it owns: the KPI strip, the velocity and storage charts, the
 * "This platform" card with the top writable layers, and the deployments
 * table with its inspector. What feeds it: the server-rendered page hands
 * over the real data — projects, deployments, machine totals — and this
 * keeps the machine numbers moving, re-reading the daemon every five
 * seconds while the toggle says live.
 */

export interface OverviewLiveData {
  /** The projects, with their deployment cadence for the sparklines. */
  projects: Array<{
    id: string;
    name: string;
    slug: string;
    status: string;
    deploymentsCount: number;
    domainsCount: number;
    databasesCount: number;
    sparkline: number[];
  }>;
  machine: { cpuCores: number; memoryTotalBytes: number };
  initialSpace: SpaceReport | null;
  initialContainers: ContainerStat[];
  installedApps: string[];
  velocity: VelocityPoint[];
  deployments: Deployment[];
  /** The table's rows, mapped for the design's columns. */
  tableRows: Array<{
    deployment: Deployment;
    projectName: string;
    projectSlug: string;
    commit: string;
    branch: string;
    status: DeployStatus;
    durationSec: number | null;
    createdAt: string;
  }>;
}

const POLL_MS = 5_000;
const GB = 1024 ** 3;

export function OverviewLive({ data }: { data: OverviewLiveData }) {
  const router = useRouter();
  const [live, setLive] = React.useState(true);
  const [space, setSpace] = React.useState(data.initialSpace);
  const [containers, setContainers] = React.useState(data.initialContainers);
  const [lastUpdatedSec, setLastUpdatedSec] = React.useState(0);
  const [range, setRange] = React.useState<'7d' | '14d' | '30d'>('14d');
  const [selectedVelocityDate, setSelectedVelocityDate] = React.useState<
    string | null
  >(null);
  const [deployFilter, setDeployFilter] = React.useState<
    'all' | DeployStatus
  >('all');
  const [selectedDeployment, setSelectedDeployment] =
    React.useState<Deployment | null>(null);

  // The machine, re-read every five seconds. A read that fails keeps the
  // last good numbers — a panel that blanks on one slow daemon is a panel
  // nobody trusts.
  React.useEffect(() => {
    if (!live) return;
    let cancelled = false;

    const tick = async () => {
      const results = await Promise.all([
        browserApi.get<SystemState>(`/system/containers`).catch(() => null),
        browserApi.get<SpaceReport>(`/system/space`).catch(() => null),
      ]);
      if (cancelled) return;
      if (results[0]?.containers) setContainers(results[0].containers);
      if (results[1]) setSpace(results[1]);
      setLastUpdatedSec(0);
    };

    void tick();
    const poll = setInterval(tick, POLL_MS);
    const ticker = setInterval(
      () => setLastUpdatedSec((s) => s + 1),
      1000,
    );
    return () => {
      cancelled = true;
      clearInterval(poll);
      clearInterval(ticker);
    };
  }, [live]);

  // A session that may not see the machine stands down quietly.
  const machineVisible =
    space !== null || containers.length > 0;

  const memUsedBytes = containers.reduce(
    (sum, c) => sum + (c.memoryBytes ?? 0),
    0,
  );
  const cpuUsedCores =
    containers.reduce((sum, c) => sum + (c.cpuPercent ?? 0), 0) / 100;
  const memUsedPct =
    data.machine.memoryTotalBytes > 0
      ? Math.round((memUsedBytes / data.machine.memoryTotalBytes) * 100)
      : null;

  const segments = space ? toStorageSegments(space) : null;
  const usedDiskGb = space ? space.disk.used / GB : null;
  const diskUsedPct = space ? Math.round(space.disk.usedPercent) : null;
  const totalDiskGb = space ? space.disk.total / GB : null;

  const filteredRows = data.tableRows.filter((row) => {
    if (deployFilter !== 'all' && row.status !== deployFilter) return false;
    if (selectedVelocityDate && !row.createdAt.includes(selectedVelocityDate))
      return false;
    return true;
  });

  return (
    <div className="space-y-8">
      {/* The KPI strip, with the live toggle. */}
      <div>
        <div className="mb-4 flex items-center justify-between gap-4">
          <span />
          {machineVisible ? (
            <button
              onClick={() => setLive((v) => !v)}
              className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-zinc-200 px-3 py-1.5 text-xs text-zinc-700 transition-colors hover:bg-zinc-100 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-900"
            >
              {live ? (
                <Pause className="h-3.5 w-3.5 text-orange-500" />
              ) : (
                <Play className="h-3.5 w-3.5" />
              )}
              <span className="tabular-nums">
                {live ? `Live · ${lastUpdatedSec}s ago` : 'Telemetry paused'}
              </span>
            </button>
          ) : null}
        </div>

        <div className="grid grid-cols-1 divide-y divide-zinc-200 border border-zinc-200 rounded-lg bg-white sm:grid-cols-2 sm:divide-x sm:divide-y-0 dark:border-zinc-800/80 dark:bg-zinc-900/40 dark:divide-zinc-800/80">
          <button
            onClick={() => router.push('/projects')}
            className="p-5 text-left transition-colors hover:bg-zinc-50 dark:hover:bg-zinc-900/70"
          >
            <div className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
              Active projects
            </div>
            <div className="mt-2 flex items-baseline justify-between">
              <span className="text-2xl font-semibold font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
                {data.projects.length}
              </span>
              <span className="text-xs tabular-nums text-zinc-500 dark:text-zinc-400">
                {data.projects.reduce((s, p) => s + p.domainsCount, 0)} domains ·{' '}
                {data.projects.reduce((s, p) => s + p.databasesCount, 0)} DBs
              </span>
            </div>
          </button>

          <div className="p-5">
            <div className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
              Deployments shipped
            </div>
            <div className="mt-2 flex items-baseline justify-between">
              <span className="text-2xl font-semibold font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
                {data.deployments.length}
              </span>
              <span className="text-xs font-medium tabular-nums text-rose-600 dark:text-rose-400">
                {data.tableRows.filter((r) => r.status === 'building').length}{' '}
                running ·{' '}
                {data.tableRows.filter((r) => r.status === 'failed').length}{' '}
                failed
              </span>
            </div>
          </div>

          <button
            onClick={() => router.push('/system')}
            className="p-5 text-left transition-colors hover:bg-zinc-50 dark:hover:bg-zinc-900/70"
          >
            <div className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
              Compute &amp; RAM
            </div>
            <div className="mt-2 flex items-baseline justify-between">
              <span className="text-2xl font-semibold font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
                {(memUsedBytes / GB).toFixed(1)}{' '}
                <span className="text-sm font-normal text-zinc-500">GB</span>
              </span>
              <span className="text-xs tabular-nums text-zinc-500 dark:text-zinc-400">
                {memUsedPct !== null ? `${memUsedPct}% of ${(data.machine.memoryTotalBytes / GB).toFixed(1)} GB` : `${(data.machine.memoryTotalBytes / GB).toFixed(1)} GB total`} ·{' '}
                {cpuUsedCores.toFixed(2)}c
              </span>
            </div>
          </button>

          <button
            onClick={() => router.push('/system')}
            className="p-5 text-left transition-colors hover:bg-zinc-50 dark:hover:bg-zinc-900/70"
          >
            <div className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
              Host disk
            </div>
            <div className="mt-2 flex items-baseline justify-between">
              <span className="text-2xl font-semibold font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
                {usedDiskGb !== null ? usedDiskGb.toFixed(1) : '—'}{' '}
                <span className="text-sm font-normal text-zinc-500">GB</span>
              </span>
              {diskUsedPct !== null && totalDiskGb !== null ? (
                <span
                  className={`text-xs font-medium tabular-nums ${
                    diskUsedPct >= 85
                      ? 'text-amber-600 dark:text-amber-400'
                      : 'text-emerald-600 dark:text-emerald-400'
                  }`}
                >
                  {diskUsedPct}% of {totalDiskGb.toFixed(0)} GB
                </span>
              ) : (
                <span className="text-xs tabular-nums text-zinc-500">
                  of the root disk
                </span>
              )}
            </div>
          </button>
        </div>
      </div>

      {/* The charts */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        <section className="rounded-lg border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-zinc-900/40 xl:col-span-7">
          <DeploymentVelocityChart
            data={data.velocity}
            range={range}
            onRangeChange={setRange}
            selectedDate={selectedVelocityDate}
            onSelectDate={setSelectedVelocityDate}
          />
        </section>

        <section className="rounded-lg border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-zinc-900/40 xl:col-span-5">
          {segments ? (
            <StorageCompositionChart
              segments={segments.segments}
              totalGb={segments.totalGb}
            />
          ) : (
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              The space report is not available to this session.
            </p>
          )}
        </section>
      </div>

      {/* Projects and the platform */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        <section className="overflow-hidden rounded-lg border border-zinc-200 bg-white dark:border-zinc-800/80 dark:bg-zinc-900/40 xl:col-span-8">
          <div className="flex items-center justify-between gap-4 border-b border-zinc-200 px-6 py-4 dark:border-zinc-800/80">
            <div>
              <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                Your projects
              </h2>
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                Click any workspace to open its full project console
              </p>
            </div>
            <button
              onClick={() => router.push('/projects')}
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-xs font-medium text-orange-600 hover:underline dark:text-orange-400"
            >
              <span>All projects</span>
              <ArrowUpRight className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="divide-y divide-zinc-200 dark:divide-zinc-800/80">
            {data.projects.length === 0 ? (
              <p className="px-6 py-8 text-sm text-zinc-500 dark:text-zinc-400">
                No projects yet. Make the first one — it is what everything
                here is for.
              </p>
            ) : (
              data.projects.map((proj) => (
                <div
                  key={proj.id}
                  onClick={() => router.push(`/projects/${proj.slug}`)}
                  className="flex cursor-pointer items-center justify-between gap-4 px-6 py-3.5 transition-colors hover:bg-zinc-50 dark:hover:bg-zinc-900/70"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2.5">
                      <span className="truncate text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                        {proj.name}
                      </span>
                      <span className="truncate font-mono text-xs text-zinc-400 dark:text-zinc-500">
                        {proj.slug}
                      </span>
                    </div>
                    <div className="mt-0.5 text-xs tabular-nums text-zinc-500 dark:text-zinc-400">
                      {proj.deploymentsCount} deployments · {proj.domainsCount}{' '}
                      domains · {proj.databasesCount} database
                    </div>
                  </div>

                  <div className="hidden shrink-0 items-center gap-6 sm:flex">
                    <MiniSparkline
                      data={proj.sparkline}
                      accent={proj.deploymentsCount > 0}
                    />
                    <span className="w-12 text-right text-xs font-medium text-emerald-600 dark:text-emerald-400">
                      Active
                    </span>
                  </div>
                </div>
              ))
            )}
          </div>
        </section>

        <section className="flex flex-col justify-between rounded-lg border border-zinc-200 bg-white dark:border-zinc-800/80 dark:bg-zinc-900/40 xl:col-span-4">
          <div>
            <div className="flex items-center justify-between border-b border-zinc-200 px-6 py-4 dark:border-zinc-800/80">
              <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                This platform
              </h2>
              <button
                onClick={() => router.push('/settings/applications')}
                className="shrink-0 whitespace-nowrap text-xs font-medium text-orange-600 hover:underline dark:text-orange-400"
              >
                Manage
              </button>
            </div>
            <div className="space-y-3 border-b border-zinc-200 px-6 py-4 dark:border-zinc-800/80">
              {data.installedApps.length === 0 ? (
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  No applications installed yet.
                </p>
              ) : (
                data.installedApps.map((title) => (
                  <div
                    key={title}
                    className="flex items-center justify-between text-xs"
                  >
                    <span className="font-medium text-zinc-800 dark:text-zinc-200">
                      {title}
                    </span>
                    <span className="font-medium text-emerald-600 dark:text-emerald-400">
                      Installed
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="space-y-3 px-6 py-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                Top writable container layers
              </span>
              <button
                onClick={() => router.push('/system')}
                className="text-xs text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100"
              >
                Full machine view
              </button>
            </div>
            <div className="space-y-2">
              {containers.length === 0 ? (
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  Nothing is running.
                </p>
              ) : (
                containers
                  .slice()
                  .sort(
                    (a, b) =>
                      (b.diskBytes ?? 0) - (a.diskBytes ?? 0),
                  )
                  .filter((c) => (c.diskBytes ?? 0) > 0)
                  .slice(0, 4)
                  .map((c) => {
                    const max = Math.max(
                      ...containers.map((x) => x.diskBytes ?? 0),
                      1,
                    );
                    return (
                      <div key={c.name} className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="max-w-[190px] truncate font-mono text-zinc-700 dark:text-zinc-300">
                            {c.name}
                          </span>
                          <span className="font-mono tabular-nums text-zinc-500 dark:text-zinc-400">
                            {fmtBytes(c.diskBytes ?? 0)}
                          </span>
                        </div>
                        <div className="h-1 w-full overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-800">
                          <div
                            className="h-full rounded-full bg-orange-500"
                            style={{
                              width: `${Math.max(4, ((c.diskBytes ?? 0) / max) * 100)}%`,
                            }}
                          />
                        </div>
                      </div>
                    );
                  })
              )}
            </div>
          </div>
        </section>
      </div>

      {/* The deployments */}
      <section className="overflow-hidden rounded-lg border border-zinc-200 bg-white dark:border-zinc-800/80 dark:bg-zinc-900/40">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-zinc-200 px-6 py-4 dark:border-zinc-800/80">
          <div>
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Deployments
            </h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              What has been shipped, blocked, or failed — click any row to
              inspect build output.
            </p>
          </div>

          <div className="flex items-center gap-1 rounded-lg border border-zinc-200 bg-zinc-100 p-0.5 dark:border-zinc-800 dark:bg-zinc-900">
            {(['all', 'success', 'building', 'blocked', 'failed'] as const).map(
              (statusValue) => (
                <button
                  key={statusValue}
                  onClick={() => setDeployFilter(statusValue)}
                  className={`whitespace-nowrap shrink-0 rounded-md px-2.5 py-1 text-xs font-medium capitalize transition-colors ${
                    deployFilter === statusValue
                      ? 'bg-white text-zinc-900 shadow-xs dark:bg-zinc-800 dark:text-zinc-100'
                      : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
                  }`}
                >
                  {statusValue}
                </button>
              ),
            )}
          </div>
        </div>

        <ScrollArea className="max-h-[340px]">
          <table className="w-full border-collapse text-left">
            <thead className="sticky top-0 z-10 bg-white backdrop-blur-xs dark:bg-zinc-950/95">
              <tr className="border-b border-zinc-200 text-[11px] font-medium text-zinc-500 dark:border-zinc-800/80 dark:text-zinc-400">
                <th className="px-6 py-2.5">Project</th>
                <th className="px-4 py-2.5">Commit</th>
                <th className="px-4 py-2.5 text-right">Duration</th>
                <th className="px-4 py-2.5 text-right">Timestamp</th>
                <th className="px-6 py-2.5 text-right">Outcome</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-200 text-xs dark:divide-zinc-800/80">
              {filteredRows.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-10 text-center text-zinc-500 dark:text-zinc-400">
                    No deployments match the selected filter.
                  </td>
                </tr>
              ) : (
                filteredRows.map((row) => (
                  <tr
                    key={row.deployment.id}
                    onClick={() =>
                      setSelectedDeployment(row.deployment)
                    }
                    className="h-11 cursor-pointer transition-colors hover:bg-zinc-50 dark:hover:bg-zinc-900/70"
                  >
                    <td className="px-6 font-medium text-zinc-900 dark:text-zinc-100">
                      {row.projectName}
                    </td>
                    <td className="px-4 font-mono tabular-nums text-zinc-500 dark:text-zinc-400">
                      {row.branch} · {row.commit}
                    </td>
                    <td className="px-4 text-right font-mono tabular-nums text-zinc-600 dark:text-zinc-300">
                      {row.durationSec !== null ? `${row.durationSec}s` : '—'}
                    </td>
                    <td className="px-4 text-right font-mono tabular-nums text-zinc-500 dark:text-zinc-400">
                      {new Date(row.createdAt).toLocaleString()}
                    </td>
                    <td className="px-6 text-right">
                      <StatusLabel
                        status={row.status}
                        labelOverride={STATUS_LABEL[row.status]}
                      />
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </ScrollArea>
      </section>

      {selectedDeployment ? (
        <DeploymentSlideOver
          deployment={selectedDeployment}
          projectName={
            data.tableRows.find(
              (r) => r.deployment.id === selectedDeployment.id,
            )?.projectName ?? ''
          }
          onClose={() => setSelectedDeployment(null)}
        />
      ) : null}
    </div>
  );
}

function fmtBytes(bytes: number): string {
  if (bytes >= GB) return `${(bytes / GB).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(0)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}
