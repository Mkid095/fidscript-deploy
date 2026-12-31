import { Suspense } from 'react';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { Plus } from 'lucide-react';

import { getProject } from '@/lib/api/project';
import {
  getBuildConfig,
  getDeployments,
  getGitIntegration,
  getProjectEnvVars,
  liveDeployment,
} from '@/lib/api/resources';
import { GitIntegrationCard } from '@/components/project/git-integration-card';
import { ResourcesCard } from '@/components/project/resources-card';
import { StrategyCard } from '@/components/project/strategy-card';
import { EnvironmentGateCard } from '@/components/project/env-gate-card';
import { ProductionCard } from '@/components/project/deployments-production';
import { DeploymentHistoryTable } from '@/components/project/deployment-history-table';
import { DeploymentLiveRefresher } from '@/components/project/deployment-live-refresher';
import { DeploymentQueueStrip } from '@/components/project/deployment-queue-strip';
import { DeploymentEnvVarsCard } from '@/components/project/deployment-env-vars-card';
import { DeploymentsTabs } from '@/components/project/deployments-tabs';
import { ProjectObservabilityPanel } from '@/components/project/project-observability-panel';

export const metadata = { title: 'Deployments' };

/**
 * The project's deployments, in three parts.
 *
 * Deployment is what is live and the build history. Settings is how a build
 * is made: the resource ceilings, the Git connection, and the environment
 * gate. Environment variables is the value a deployment builds with. The
 * active part is the page's `tab` query parameter, read here so the panel
 * renders server-side and the tab bar only moves the address.
 */
export default async function ProjectDeploymentsPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<{ tab?: string }>;
}) {
  const { projectId } = await params;
  const { tab } = await searchParams;
  const active: 'deployment' | 'settings' | 'env' | 'traffic' =
    tab === 'settings' || tab === 'env' || tab === 'traffic' ? tab : 'deployment';

  const project = await getProject(projectId).catch(() => null);
  if (!project) redirect('/projects');

  const [deployments, git, buildConfig, envVars] = await Promise.all([
    getDeployments(project.id).catch(() => []),
    getGitIntegration(project.id).catch(() => null),
    getBuildConfig(project.id),
    getProjectEnvVars(project.id),
  ]);

  const base = `/projects/${project.slug}`;

  // What is live right now — the same read the top bar makes.
  const live = liveDeployment(deployments);
  const inFlight = deployments.some((deployment) =>
    ['QUEUED', 'PENDING', 'BUILDING', 'DEPLOYING'].some(
      (status) => deployment.status.toUpperCase() === status,
    ),
  );
  const liveUrl = live?.deploymentUrl ?? null;
  const liveState: 'live' | 'building' | 'none' = live
    ? 'live'
    : inFlight
      ? 'building'
      : 'none';

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-6 py-8 lg:px-10">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
            Deployments
          </h1>
          <p className="mt-1 text-sm text-zinc-500 tabular-nums dark:text-zinc-400">
            {deployments.length} so far
            {git?.autoDeploy && git.branch
              ? ` · auto-deploys on every push to ${git.branch}`
              : ''}
            .
          </p>
        </div>

        <Link
          href={`${base}/deployments/new`}
          className="inline-flex items-center gap-1.5 rounded-md bg-orange-500 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-orange-600"
        >
          <Plus className="h-3.5 w-3.5" />
          <span>
            {deployments.length === 0 ? 'Initialize deployment' : 'Deploy new version'}
          </span>
        </Link>
      </div>

      <Suspense>
        <DeploymentsTabs />
      </Suspense>

      {active === 'deployment' ? (
        <div className="space-y-6">
          {/* Keeps the list + production card current while a build moves;
              no manual reload needed. */}
          <DeploymentLiveRefresher inFlight={inFlight} />

          {/* The queue's own view: what waits, what is moving, who holds
              the lane, and whether the scheduler is clean — read live. */}
          <DeploymentQueueStrip projectId={project.id} />

          {/* What is live, and how the builds have looked */}
          <ProductionCard
            deployments={deployments}
            live={live}
            liveState={liveState}
            liveUrl={liveUrl}
          />

          {/* Every build */}
          <DeploymentHistoryTable
            deployments={deployments}
            projectName={project.name}
            projectSlug={project.slug}
            currentId={live?.id ?? null}
          />
        </div>
      ) : null}

      {active === 'settings' ? (
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
          <div className="xl:col-span-7">
            {git ? (
              <GitIntegrationCard
                projectId={project.id}
                status={git}
                liveUrl={liveUrl}
              />
            ) : (
              <section className="rounded-lg border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-zinc-900/40">
                <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                  Git
                </h2>
                <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                  No Git connection could be read.{' '}
                  <Link
                    href="/settings/integrations"
                    className="text-orange-600 hover:underline dark:text-orange-400"
                  >
                    Connect GitHub
                  </Link>{' '}
                  to deploy by push.
                </p>
              </section>
            )}
          </div>
          <div className="xl:col-span-5">
            <div className="space-y-6">
              <StrategyCard
                projectId={project.id}
                buildConfig={buildConfig}
              />
              <ResourcesCard projectId={project.id} buildConfig={buildConfig} />
            </div>
          </div>
        </div>
      ) : null}

      {active === 'env' ? (
        <div className="space-y-6">
          <DeploymentEnvVarsCard
            projectId={project.id}
            envVars={envVars}
          />
          <EnvironmentGateCard
            projectId={project.id}
            buildConfig={buildConfig}
          />
        </div>
      ) : null}

      {active === 'traffic' ? (
        <ProjectObservabilityPanel projectId={project.id} />
      ) : null}
    </div>
  );
}
