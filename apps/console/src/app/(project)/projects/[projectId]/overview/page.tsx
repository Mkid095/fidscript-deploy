import { redirect } from 'next/navigation';

import {
  getInstantApp,
  getProject,
  getProjectBuckets,
  getProjectHealth,
  getProjectMembers,
  getProjectResources,
} from '@/lib/api/project';
import {
  getDatabases,
  getDeployments,
  getDomains,
  getFunctions,
  getProjectEvents,
} from '@/lib/api/resources';
import type { ProjectShape } from '@/lib/api/types';
import { ProjectOverview } from '@/components/project/project-overview';
import { OverviewDeployments } from '@/components/project/project-overview-deployments';

export const metadata = { title: 'Overview' };

/**
 * The project's overview.
 *
 * The project's dashboard: what it is, what is up, what is not, and what
 * to do next. Every section is fed from the API — the services tiles are
 * their real states, not guesses.
 */
export default async function ProjectOverviewPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;

  const project = await getProject(projectId).catch(() => null);
  if (!project) redirect('/projects');

  const [
    instant,
    deployments,
    members,
    resources,
    buckets,
    domains,
    databases,
    functions,
    events,
    health,
  ] = await Promise.all([
    getInstantApp(project.id).catch(() => null),
    getDeployments(project.id).catch(() => []),
    getProjectMembers(project.id).catch(() => []),
    getProjectResources(project.id).catch(() => ({
      databases: 0,
      functions: 0,
      deployments: 0,
      domains: 0,
      emailDomains: 0,
    })),
    getProjectBuckets(project.id),
    getDomains(project.id).catch(() => []),
    getDatabases(project.id).catch(() => []),
    getFunctions(project.id).catch(() => []),
    getProjectEvents(project.id).catch(() => []),
    getProjectHealth(project.id),
  ]);

  // The owner is in the project whether or not they are on the members list.
  const memberCount = members.length + 1;

  const shape: ProjectShape = project.shape ?? 'DEPLOYMENT';

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-6 py-8 lg:px-10">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
          {project.name}
        </h1>
        <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
          {shapeLabel(shape)} · {project.status.toLowerCase()}
        </p>
      </div>

      <ProjectOverview
        projectSlug={project.slug}
        shape={shape}
        deploymentOn={project.deploymentOn ?? true}
        instant={instant}
        deployments={deployments}
        domains={domains}
        databases={databases}
        functions={functions}
        emailDomains={resources.emailDomains}
        buckets={buckets}
        memberCount={memberCount}
        whatsapp={false}
        events={events}
        health={health}
        deploymentRows={(rows) => (
          <OverviewDeployments
            deployments={rows}
            projectName={project.name}
          />
        )}
      />
    </div>
  );
}

/** The shape, said the way a person would say it. */
function shapeLabel(shape: string): string {
  if (shape === 'BACKEND') return 'Backend as a service';
  if (shape === 'BOTH') return 'Backend and deployments';
  return 'Deployments';
}
