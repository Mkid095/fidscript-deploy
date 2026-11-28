import Link from 'next/link';
import { redirect } from 'next/navigation';

import { getProject } from '@/lib/api/project';
import {
  getGithubConnection,
  getGithubRepos,
  type GithubConnection,
} from '@/lib/api/integrations';
import {
  getDomains,
  getDeployments,
  getGitIntegration,
  getBuildConfig,
} from '@/lib/api/resources';
import { DeploymentWizard } from '@/components/project/deployment-wizard';
import { QuickRedeploy } from '@/components/project/deployment-quick-redeploy';
import { DeploymentAlreadyInitialized } from '@/components/project/deployment-already-initialized';

export const metadata = { title: 'Deployment' };

/**
 * A new deployment.
 *
 * From a repository to a running application, in four steps.
 *
 * This route is the initializer. A project is initialized once — the
 * platform enforces the one-deployment rule in the database — so a project
 * that is already initialized (and has a Git source to build the next
 * version from) is not shown the initializer: it reads what happened,
 * and lands on the deployments screen, where the next version is one
 * press away.
 */
export default async function NewDeploymentPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;

  const project = await getProject(projectId).catch(() => null);
  if (!project) redirect('/projects');

  if (project.deploymentOn === false) {
    redirect(`/projects/${project.slug}/overview`);
  }

  const [domains, deployments, git, repos, connection, buildConfig] =
    await Promise.all([
      getDomains(project.id).catch(() => []),
      getDeployments(project.id).catch(() => []),
      getGitIntegration(project.id).catch(() => null),
      getGithubRepos().catch(() => []),
      getGithubConnection().catch(
        (): GithubConnection => ({ connected: false }),
      ),
      getBuildConfig(project.id).catch(() => null),
    ]);

  // The variables a deployment may not proceed without: the operator's own
  // required list, plus any manifest row that is marked required. Names
  // only — the wizard shows the miss, the gate enforces it, and the values
  // are the operator's to set, never read back out of a report.
  const requiredKeys: string[] = [];
  for (const key of buildConfig?.requiredEnvVars ?? []) {
    if (key && !requiredKeys.includes(key)) requiredKeys.push(key);
  }
  for (const req of buildConfig?.envRequirements ?? []) {
    if (req?.required && req.key && !requiredKeys.includes(req.key)) {
      requiredKeys.push(req.key);
    }
  }
  const envGate: 'fail' | 'warn' | 'off' =
    buildConfig?.envGate === 'warn' || buildConfig?.envGate === 'off'
      ? buildConfig.envGate
      : 'fail';

  const initialized = git?.deploymentInitialized ?? deployments.length > 0;
  const backHref = `/projects/${project.slug}/deployments`;

  // Already initialized, and a Git source to build the next version from:
  // the initializer is not the screen this person is on.
  const latest = deployments[0] ?? null;
  const latestSourceUrl =
    latest?.release?.sourceUrl?.startsWith('http') ? latest.release.sourceUrl : null;

  if (initialized && latestSourceUrl) {
    return (
      <div className="mx-auto max-w-7xl space-y-6 px-6 py-8 lg:px-10">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
            Deploy new version
          </h1>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
            {`The next version of ${project.name}’s deployment.`}
          </p>
        </div>
        <DeploymentAlreadyInitialized backHref={backHref} />
      </div>
    );
  }

  // What is up right now, if anything. A new deployment replaces it, so
  // the wizard says so and asks for the plain yes before it takes the
  // name.
  const live = deployments.find(
    (deployment) => deployment.status.toUpperCase() === 'SUCCESS',
  );
  const liveDeploymentLabel = live
    ? live.release?.version
      ? `the deployment ${live.release.version}`
      : 'your live deployment'
    : null;

  // The quick path: a project that has deployed before is not made to redo
  // the wizard for the same source — the newest attempt is one press away.
  const quick =
    latestSourceUrl
      ? {
          version: latest!.release!.version ?? 'the last deployment',
          lastFailed: latest!.status.toUpperCase() === 'FAILED',
          gitUrl: latestSourceUrl,
          branch: latest!.release!.branch ?? 'main',
        }
      : null;

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-6 py-8 lg:px-10">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
            {initialized ? 'Deploy new version' : 'Initialize deployment'}
          </h1>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
            {initialized
              ? `The next version of ${project.name}’s deployment — the source, the branch or the settings change.`
              : `The first deployment of ${project.name} — the one it will keep, with every push a new version of it.`}
          </p>
        </div>

        {deployments.length > 0 ? (
          <Link
            href={backHref}
            className="rounded-md border border-zinc-200 px-3.5 py-1.5 text-xs font-medium text-zinc-600 hover:bg-zinc-50 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-900"
          >
            Back to deployments
          </Link>
        ) : null}
      </div>

      {quick ? (
        <QuickRedeploy
          projectId={project.id}
          projectSlug={project.slug}
          version={quick.version}
          lastFailed={quick.lastFailed}
          gitUrl={quick.gitUrl}
          branch={quick.branch}
        />
      ) : null}

      <DeploymentWizard
        projectId={project.id}
        projectSlug={project.slug}
        requiredKeys={requiredKeys}
        envGate={envGate}
        domains={domains.map((domain) => ({
          id: domain.id,
          domain: domain.domain,
          dnsStatus: domain.dnsStatus ?? 'pending',
          attached: Boolean(domain.deploymentId),
        }))}
        liveDeploymentLabel={liveDeploymentLabel}
        repos={repos}
        githubAccount={{
          connected: connection.connected,
          username: connection.username ?? null,
        }}
      />
    </div>
  );
}
