import { getProjectSummaries } from '@/lib/api/projects';
import { getDeployments } from '@/lib/api/resources';
import { ProjectsGrid, type ProjectCard } from '@/components/platform/projects-grid';

/**
 * The projects, in the new design: the search box and the three-column
 * grid of workspaces. Making a new one lives in the top bar.
 */
export const metadata = { title: 'Projects' };

function relativeWhen(iso: string | null): string | null {
  if (!iso) return null;
  const then = new Date(iso);
  const days = Math.floor((Date.now() - then.getTime()) / 86_400_000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days} days ago`;
  if (days < 30) return `${Math.floor(days / 7)}w ago`;
  return `${Math.floor(days / 30)}mo ago`;
}

export default async function ProjectsPage() {
  const summaries = await getProjectSummaries().catch(() => []);

  // The cadence of each project's deployments, for the sparkline.
  const sparkDays: string[] = [];
  for (let i = 6; i >= 0; i -= 1) {
    sparkDays.push(
      new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10),
    );
  }

  const historyByProject = await Promise.all(
    summaries.map(async (summary) => {
      const history = await getDeployments(summary.project.id).catch(() => []);
      return {
        summary,
        history,
        sparkline: sparkDays.map((key) =>
          history.filter((d) => d.createdAt.slice(0, 10) === key).length,
        ),
      };
    }),
  );

  const cards: ProjectCard[] = historyByProject.map(
    ({ summary, sparkline }) => ({
      id: summary.project.id,
      name: summary.project.name,
      slug: summary.project.slug,
      status: summary.project.status,
      description: summary.project.description ?? null,
      deploymentsCount: summary.deployments,
      domainsCount: summary.domains,
      databasesCount: summary.databases,
      sparkline,
      lastDeployed: relativeWhen(summary.lastDeployAt ?? null),
    }),
  );

  return <ProjectsGrid projects={cards} />;
}
