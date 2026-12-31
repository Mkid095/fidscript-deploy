import {
  applications,
} from '@/lib/api/platform';
import { getProjectSummaries, listProjects } from '@/lib/api/projects';
import { getDeployments } from '@/lib/api/resources';
import { getMachineState } from '@/lib/api/metrics';
import {
  OverviewLive,
  type OverviewLiveData,
} from '@/components/platform/overview-live';
import { toDeployStatus } from '@/lib/deployments/status';

/**
 * The platform's overview, in the new design.
 *
 * The page gathers the real data — the projects, their deployment
 * histories, the machine's totals, and the space report — and hands it
 * to the live section, which keeps the machine numbers moving. Every
 * number that shows is a number the platform knows; the sections it
 * cannot know stand down quietly instead of inventing.
 */
export const metadata = { title: 'Overview' };

const DAYS = 30;

function dayKey(iso: string): string {
  return iso.slice(0, 10);
}

function prettyDay(key: string): string {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

export default async function OverviewPage() {
  // Only the data the landing section actually renders first is awaited here.
  // The machine telemetry (/system/containers + /system/space) is deliberately
  // NOT awaited: it is the slow docker enumeration, and OverviewLive already
  // fetches it on the client the instant it mounts (its tick()). SSR-ing it
  // would just double-fetch AND hold up the entire post-login page. Those cards
  // hydrate a beat after first paint.
  const [apps, machine, projects] = await Promise.all([
    applications().catch(() => []),
    getMachineState().catch(() => null),
    listProjects().catch(() => []),
  ]);

  // The deployment history of every project: the velocity, the table,
  // and the sparklines are all cuts of the same history.
  const histories = await Promise.all(
    projects.map(async (project) => {
      const deployments = await getDeployments(project.id).catch(() => []);
      return { project, deployments };
    }),
  );

  const allDeployments = histories.flatMap((h) => h.deployments);
  const nameById = new Map(projects.map((p) => [p.id, p.name]));

  // One day of the velocity, for the last thirty.
  const days: string[] = [];
  for (let i = DAYS - 1; i >= 0; i -= 1) {
    days.push(
      new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10),
    );
  }
  const velocity = days.map((key) => {
    const inDay = allDeployments.filter(
      (d) => dayKey(d.createdAt) === key,
    );
    return {
      date: prettyDay(key),
      success: inDay.filter((d) => toDeployStatus(d.status) === 'success').length,
      blocked: inDay.filter((d) => toDeployStatus(d.status) === 'blocked').length,
      failed: inDay.filter((d) => toDeployStatus(d.status) === 'failed').length,
    };
  });

  // The KPIs' project counts come from the same histories.
  const projectSummaries = await getProjectSummaries().catch(() => []);
  const countsByProject = new Map(
    projectSummaries.map((summary) => [
      summary.project.id,
      { domains: summary.domains, databases: summary.databases },
    ]),
  );

  // A sparkline per project: deployments per day, the last seven.
  const sparkDays: string[] = [];
  for (let i = 6; i >= 0; i -= 1) {
    sparkDays.push(new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10));
  }

  const data: OverviewLiveData = {
    projects: projects.map((project) => {
      const history = histories.find((h) => h.project.id === project.id)
        ?.deployments ?? [];
      const counts = countsByProject.get(project.id);
      return {
        id: project.id,
        name: project.name,
        slug: project.slug,
        status: project.status,
        deploymentsCount: history.length,
        domainsCount: counts?.domains ?? 0,
        databasesCount: counts?.databases ?? 0,
        sparkline: sparkDays.map((key) =>
          history.filter((d) => dayKey(d.createdAt) === key).length,
        ),
      };
    }),
    machine: {
      cpuCores: machine?.cpuCores ?? 0,
      memoryTotalBytes: machine?.memoryTotal ?? 0,
    },
    initialSpace: null,
    initialContainers: [],
    installedApps: apps.filter((app) => app.installed).map((app) => app.title),
    velocity,
    deployments: allDeployments,
    tableRows: allDeployments.slice(0, 60).map((deployment) => {
      const durationSec =
        deployment.completedAt !== null
          ? Math.round(
              (new Date(deployment.completedAt).getTime() -
                new Date(deployment.createdAt).getTime()) / 1000,
            )
          : null;
      return {
        deployment,
        projectName: nameById.get(deployment.projectId) ?? deployment.projectId,
        projectSlug:
          projects.find((p) => p.id === deployment.projectId)?.slug ?? '',
        commit: deployment.release?.commitSha?.slice(0, 8) ?? '—',
        branch: deployment.release?.branch ?? '—',
        status: toDeployStatus(deployment.status),
        durationSec,
        createdAt: deployment.createdAt,
      };
    }),
  };

  return (
    <div className="mx-auto max-w-7xl px-6 py-8 lg:px-10">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
            Overview
          </h1>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
            Your projects, deployment velocity, and live host resource
            utilization.
          </p>
        </div>
      </div>

      <OverviewLive data={data} />
    </div>
  );
}
