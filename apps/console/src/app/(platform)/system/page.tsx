import {
  getMachineCpu,
  getMachineState,
  getSiteTraffic,
  getSpace,
  getSystemLogs,
  getDeletionTasks,
  getSystemState,
} from '@/lib/api/metrics';
import { getPlatformDomain, getPlatformBackupStatus } from '@/lib/api/platform';
import { BarList } from '@/components/system/system-charts';
import { DeletionTasksCard } from '@/components/system/deletion-tasks-card';
import { BackupsCard } from '@/components/system/backups-card';
import { SystemLive, type SystemLiveData } from '@/components/system/system-live';
import type { TelemetryPoint } from '@/lib/design/types';
import type { Series } from '@/lib/api/metrics';

export const metadata = { title: 'System' };

/**
 * The machine, in the new design.
 *
 * What is running, what each of it is using, and where the disk goes —
 * kept live by the section above. Below it, what the machine has said:
 * the traffic, the logs, the cleanups, and the disaster recovery.
 *
 * The numbers come from the Docker daemon, Prometheus, and Loki — not
 * from anything the console remembers.
 */

/** The Prometheus series into the design's chart points, one tick a minute. */
function toTelemetryPoints(series: Series[]): TelemetryPoint[] {
  const first = series[0];
  if (!first || first.points.length === 0) return [];
  return first.points.map((point) => ({
    label: new Date(point.at * 1000).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }),
    cpuCores: point.value,
    memoryGb: 0,
    networkMbps: 0,
  }));
}

export default async function SystemPage() {
  const [machine, cpu, logs, traffic, domain, deletionTasks, backup, space, system] =
    await Promise.all([
      getMachineState().catch(() => null),
      getMachineCpu().catch(() => []),
      getSystemLogs().catch(() => []),
      getSiteTraffic().catch(() => []),
      getPlatformDomain().catch(() => null),
      getDeletionTasks().catch(() => []),
      // The backup card is admin-only; a non-admin session gets nothing,
      // not an error.
      getPlatformBackupStatus().catch(() => null),
      getSpace().catch(() => null),
      getSystemState().catch(() => null),
    ]);

  const grafanaUrl = domain ? `https://grafana.${domain}` : null;

  const live: SystemLiveData = {
    machine:
      machine !== null
        ? { cpuCores: machine.cpuCores, memoryTotalBytes: machine.memoryTotal }
        : null,
    cpuSeries: toTelemetryPoints(cpu),
    initialSpace: space,
    initialContainers: system?.containers ?? [],
  };

  return (
    <div className="mx-auto max-w-7xl px-6 py-8 lg:px-10">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
            System
          </h1>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
            What this machine is running, and how compute, memory, disk, and
            network are allocated.
          </p>
        </div>
        {grafanaUrl ? (
          <a
            href={grafanaUrl}
            target="_blank"
            rel="noreferrer"
            className="rounded-md bg-orange-500 px-3.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-orange-600"
          >
            Open in Grafana
          </a>
        ) : null}
      </div>

      <SystemLive data={live} />

      {/* The traffic the platform's own sites carried. */}
      <section className="mt-8 rounded-lg border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-zinc-900/40">
        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          The traffic
        </h2>
        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          The requests its own sites carried in the last hour.
        </p>
        <div className="mt-5">
          {traffic.length === 0 ? (
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              No traffic recorded in the last hour.
            </p>
          ) : (
            <BarList
              samples={traffic.map((entry) => ({
                name: entry.site,
                value: entry.requests,
              }))}
              format={(value) => `${value.toFixed(0)} requests`}
            />
          )}
        </div>
      </section>

      {/* What the machine has said. */}
      <section className="mt-8 rounded-lg border border-zinc-200 bg-white dark:border-zinc-800/80 dark:bg-zinc-900/40">
        <div className="border-b border-zinc-200 px-6 py-4 dark:border-zinc-800/80">
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            The logs
          </h2>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            What the platform has said in the last half hour.
          </p>
        </div>
        {logs.length === 0 ? (
          <p className="px-6 py-10 text-center text-sm text-zinc-500 dark:text-zinc-400">
            Nothing logged.
          </p>
        ) : (
          <div className="max-h-96 overflow-y-auto">
            <ul className="divide-y divide-zinc-200 dark:divide-zinc-800/80">
              {logs.slice(0, 80).map((entry, index) => (
                <li key={`${entry.at}-${index}`} className="px-6 py-2">
                  <p className="font-mono text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
                    <span className="text-zinc-400">{entry.source}</span>{' '}
                    {entry.line}
                  </p>
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>

      <div className="mt-8">
        <DeletionTasksCard tasks={deletionTasks} />
      </div>
      <div className="mt-8">
        <BackupsCard status={backup} />
      </div>
    </div>
  );
}
