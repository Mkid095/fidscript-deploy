import { redirect } from 'next/navigation';

import { serverApi as api } from '@/lib/api/server';
import { getProject } from '@/lib/api/project';
import { getAlertRules, getNotificationChannels } from '@/lib/api/monitoring';
import { applications } from '@/lib/api/platform';
import { AlertRulesPanel } from '@/components/project/alert-rules-panel';
import { NotificationChannelsPanel } from '@/components/project/notification-channels-panel';
import { ContainerMetricChart } from '@/components/project/container-metrics-chart';
import { AppRequestsPanel } from '@/components/project/app-requests-panel';
import { Badge } from '@/components/ui/feedback';

export const metadata = { title: 'Monitoring' };

interface Alert {
  id: string;
  severity: string;
  status: string;
  message: string;
  createdAt: string;
}

interface MetricPoint {
  value: number;
  timestamp: string;
  labels: Record<string, string>;
}

/**
 * What is firing in this project.
 *
 * The alerts the platform raised, and the numbers it keeps. Both come from
 * the API — a project that emits nothing shows an empty list, not a zero
 * dressed up as a measurement.
 */
export default async function ProjectMonitoringPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;

  const project = await getProject(projectId).catch(() => null);
  if (!project) redirect('/projects');

  const observability = (await applications().catch(() => [])).find(
    (application) => application.id === 'observability',
  );
  const grafanaUrl = observability?.url ?? null;

  const hourAgo = new Date(Date.now() - 60 * 60_000).toISOString();

  const [alerts, stats, rules, channels, cpuPoints, memoryPoints] =
    await Promise.all([
      api
        .get<{ alerts: Alert[] }>(`/projects/${project.id}/monitoring/alerts`)
        .catch(() => ({ alerts: [] as Alert[] })),
      api
        .get<{
          activeAlerts: number;
          totalMetrics: number;
          notificationChannels: number;
        }>(`/projects/${project.id}/monitoring/metrics/stats`)
        .catch(() => null),
      getAlertRules(project.id),
      getNotificationChannels(project.id),
      // The containers' own numbers, read by the platform every minute.
      api
        .get<{ metrics: MetricPoint[] }>(
          `/projects/${project.id}/monitoring/metrics?metric=container.cpu_percent&startTime=${hourAgo}`,
        )
        .catch(() => ({ metrics: [] as MetricPoint[] })),
      api
        .get<{ metrics: MetricPoint[] }>(
          `/projects/${project.id}/monitoring/metrics?metric=container.memory_bytes&startTime=${hourAgo}`,
        )
        .catch(() => ({ metrics: [] as MetricPoint[] })),
    ]);

  // One line per container: the collector labels every point with it.
  const toSeries = (metrics: MetricPoint[]) => {
    const byContainer = new Map<string, Array<{ at: number; value: number }>>();
    for (const entry of metrics) {
      const name = entry.labels?.container ?? 'the deployment';
      const points = byContainer.get(name) ?? [];
      points.push({
        at: new Date(entry.timestamp).getTime(),
        value: entry.value,
      });
      byContainer.set(name, points);
    }
    return Array.from(byContainer.entries())
      .map(([name, points]) => ({
        name,
        points: points.sort((a, b) => a.at - b.at).slice(-60),
      }))
      .filter((series) => series.points.length >= 2);
  };

  const cpuSeries = toSeries(cpuPoints.metrics);
  const memorySeries = toSeries(memoryPoints.metrics);

  const cpuUnit = Math.max(
    10,
    ...cpuSeries.flatMap((series) => series.points.map((point) => point.value)),
  );
  const memoryUnitMb = Math.max(
    64,
    ...memorySeries.flatMap((series) =>
      series.points.map((point) => point.value / 1024 ** 2),
    ),
  );

  // "Firing" is a real count: the rules the platform treats as critical.
  const criticalRules = rules.filter(
    (rule) => rule.severity === 'critical',
  ).length;

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-6 py-8 lg:px-10">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
            Monitoring
          </h1>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
            The app’s traffic, its containers’ numbers, thresholds, and
            notification routing for {project.name}.
          </p>
        </div>

        {grafanaUrl ? (
          <a
            href={grafanaUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-md border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-800 transition-colors"
          >
            <span>Open in Grafana</span>
            <span aria-hidden="true">↗</span>
          </a>
        ) : null}
      </div>

      {/* The numbers */}
      <div className="grid grid-cols-1 sm:grid-cols-3 border border-zinc-200 dark:border-zinc-800/80 rounded-lg bg-white dark:bg-zinc-900/40 divide-y sm:divide-y-0 sm:divide-x divide-zinc-200 dark:divide-zinc-800/80">
        <div className="p-5">
          <div className="text-xs text-zinc-500 dark:text-zinc-400">
            Alerts firing
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span
              className={`text-2xl font-semibold font-mono tabular-nums ${
                criticalRules > 0
                  ? 'text-rose-600 dark:text-rose-400'
                  : 'text-zinc-900 dark:text-zinc-100'
              }`}
            >
              {criticalRules}
            </span>
            <span className="text-xs text-zinc-500">
              across {rules.length} rules
            </span>
          </div>
        </div>

        <div className="p-5">
          <div className="text-xs text-zinc-500 dark:text-zinc-400">
            Metrics
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className="text-2xl font-semibold font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
              {stats ? stats.totalMetrics : '—'}
            </span>
            <span className="text-xs text-zinc-500">
              {stats ? 'kept by the platform' : 'the stats did not answer'}
            </span>
          </div>
        </div>

        <div className="p-5">
          <div className="text-xs text-zinc-500 dark:text-zinc-400">
            Notification channels
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className="text-2xl font-semibold font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
              {channels.length}
            </span>
            <span className="text-xs text-zinc-500">
              configured destinations
            </span>
          </div>
        </div>
      </div>

      {/* The app's own traffic — what it answered, live */}
      <AppRequestsPanel projectId={project.id} />

      {/* The deployment, measured */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <ContainerMetricChart
          title="CPU, as a share of a core"
          unit={Math.round(cpuUnit)}
          format="percent"
          series={cpuSeries}
          empty="No readings yet — the numbers appear about a minute after a deployment is healthy."
        />
        <ContainerMetricChart
          title="Memory footprint (MB)"
          unit={Math.round(memoryUnitMb)}
          format="plain"
          series={memorySeries}
          empty="No readings yet — the numbers appear about a minute after a deployment is healthy."
        />
      </div>

      {/* The dashboards */}
      {grafanaUrl ? (
        <section className="p-6 rounded-lg border border-zinc-200 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/40 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              The dashboards
            </h2>
            <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
              Metrics, logs and container stats, collected from everything
              this project runs.
            </p>
          </div>
          <a
            href={grafanaUrl}
            target="_blank"
            rel="noreferrer"
            className="px-4 py-2 text-xs font-medium rounded-md bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950 hover:bg-zinc-800 dark:hover:bg-zinc-200 transition-colors"
          >
            Launch Grafana
          </a>
        </section>
      ) : null}

      {/* Rules & channels */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        <div className="xl:col-span-7">
          <AlertRulesPanel
            projectId={project.id}
            rules={rules}
            channels={channels}
          />
        </div>
        <div className="xl:col-span-5">
          <NotificationChannelsPanel
            projectId={project.id}
            channels={channels}
          />
        </div>
      </div>

      {/* Alerts */}
      <section className="p-6 rounded-lg border border-zinc-200 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/40 space-y-3">
        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          Alerts
        </h2>
        {alerts.alerts.length === 0 ? (
          <div className="flex items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
            <span aria-hidden="true">✓</span>
            <span>Nothing is firing right now.</span>
          </div>
        ) : (
          <div className="divide-y divide-zinc-200 dark:divide-zinc-800/80">
            {alerts.alerts.map((alert) => (
              <div
                key={alert.id}
                className="py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs"
              >
                <span
                  className={`font-medium ${
                    alert.severity === 'critical'
                      ? 'text-rose-600 dark:text-rose-400'
                      : 'text-zinc-900 dark:text-zinc-100'
                  }`}
                >
                  {alert.message}
                </span>
                <div className="flex items-center gap-2">
                  <Badge
                    tone={alert.severity === 'critical' ? 'danger' : 'warning'}
                  >
                    {alert.severity}
                  </Badge>
                  <Badge tone="neutral">{alert.status}</Badge>
                  <span className="text-zinc-500 dark:text-zinc-400 tabular-nums">
                    {new Date(alert.createdAt).toLocaleDateString()}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
