import Link from 'next/link';
import { redirect } from 'next/navigation';

import { getProject } from '@/lib/api/project';
import {
  getDeployment,
  getDeploymentLogs,
  getDomains,
} from '@/lib/api/resources';
import { StatusLabel } from '@/components/design/ui';
import {
  STATUS_LABEL,
  toDeployStatus,
} from '@/lib/deployments/status';
import { DeploymentActions } from '@/components/project/deployment-actions';
import { DeploymentLiveLog } from '@/components/project/deployment-live-log';
import { DeploymentBuildSection } from '@/components/project/deployment-build-section';
import { DeploymentDomains } from '@/components/project/deployment-domains';
import { DeploymentEnvironmentPanel } from '@/components/project/deployment-env-panel';
import {
  DeploymentDiagnostics,
} from '@/components/project/deployment-diagnostics';

export const metadata = { title: 'Deployment' };

/**
 * One deployment.
 *
 * What it is, where it answers, what the build said, and what can be done
 * to it — stop it, start it again, roll back, or take it away.
 */
export default async function DeploymentPage({
  params,
}: {
  params: Promise<{ projectId: string; deploymentId: string }>;
}) {
  const { projectId, deploymentId } = await params;

  const project = await getProject(projectId).catch(() => null);
  if (!project) redirect('/projects');

  const deployment = await getDeployment(project.id, deploymentId).catch(
    () => null,
  );
  if (!deployment) {
    redirect(`/projects/${project.slug}/deployments`);
  }

  const logs = await getDeploymentLogs(project.id, deploymentId);
  const domains = await getDomains(project.id).catch(() => []);
  const base = `/projects/${project.slug}`;

  const status = toDeployStatus(deployment.status);
  const stopped = deployment.status.toUpperCase() === 'STOPPED';

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-6 py-8 lg:px-10">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
          {deployment.release?.version ?? 'The deployment'}
        </h1>
        <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
          {stopped ? 'stopped' : deployment.status.toLowerCase()} ·{' '}
          {deployment.release?.branch ?? 'no branch'}
        </p>
      </div>

      {/* What it is */}
      <section className="rounded-lg border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-zinc-900/40">
        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          What it is
        </h2>
        <div className="mt-4 divide-y divide-zinc-200 dark:divide-zinc-800/80">
          <Row term="Status">
            <StatusLabel
              status={status}
              labelOverride={stopped ? 'Stopped' : STATUS_LABEL[status]}
            />
          </Row>
          {deployment.waitingFor ? (
            <Row term="Why">
              <span className="max-w-[20rem] text-right text-zinc-600 dark:text-zinc-300">
                Waiting on {deployment.waitingFor.deploymentId.slice(0, 8)} ({deployment.waitingFor.status}) — the lane is held.
              </span>
            </Row>
          ) : deployment.failureReason &&
          ['failed', 'cancelled', 'superseded', 'rolled_back', 'stopped'].includes(
            deployment.status.toLowerCase(),
          ) ? (
            <Row term="Why">
              <span className="max-w-[20rem] text-right text-zinc-600 dark:text-zinc-300">
                {deployment.failureReason}
              </span>
            </Row>
          ) : null}
          <Row term="Commit">
            <span className="font-mono text-xs">
              {deployment.release?.commitSha?.slice(0, 8) ?? '—'}
            </span>
          </Row>
          <Row term="Message">
            {deployment.release?.commitMessage ?? '—'}
          </Row>
          <Row term="Repository">
            {deployment.release?.sourceUrl ?? '—'}
          </Row>
          <Row term="Made">
            <span className="font-mono text-xs tabular-nums">
              {new Date(deployment.createdAt).toLocaleString()}
            </span>
          </Row>
          <Row term="Answers at">
            {deployment.deploymentUrl ? (
              <a
                href={deployment.deploymentUrl}
                target="_blank"
                rel="noreferrer"
                className="text-orange-600 hover:underline dark:text-orange-400"
              >
                {deployment.deploymentUrl}
              </a>
            ) : (
              '—'
            )}
          </Row>
          {/* Where the image went: a SUCCESS row must say whether its
              image is durable, or local-only, or lost. */}
          {deployment.registryPushStatus ? (
            <Row term="Image">
              <span
                className="max-w-[20rem] truncate font-mono text-xs"
                title={deployment.registryPushReason ?? deployment.registryPushTag ?? undefined}
              >
                {deployment.registryPushStatus}
                {deployment.registryPushStatus === 'pushed' && deployment.registryPushTag
                  ? ` · ${deployment.registryPushTag}`
                  : ''}
              </span>
            </Row>
          ) : null}
        </div>
      </section>

      {/* What can be done */}
      <section className="rounded-lg border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-zinc-900/40">
        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          What can be done
        </h2>
        <div className="mt-4">
          <DeploymentActions
            projectId={project.id}
            deploymentId={deployment.id}
            status={deployment.status}
            autoDeploy={project.autoDeploy ?? true}
            gitUrl={deployment.release?.sourceUrl ?? null}
            branch={deployment.release?.branch ?? null}
          />
        </div>
        <div className="mt-4 flex flex-wrap gap-2 border-t border-zinc-200 pt-4 dark:border-zinc-800/80">
          <Link
            href={`${base}/domains`}
            className="rounded-md border border-zinc-200 px-3.5 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            Add a domain
          </Link>
          <Link
            href={`${base}/deployments`}
            className="rounded-md border border-zinc-200 px-3.5 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            All deployments
          </Link>
        </div>
      </section>

      {/* The names it answers on */}
      <section className="rounded-lg border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-zinc-900/40">
        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          The names it answers on
        </h2>
        <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
          Its own address under the platform&apos;s domain, and any name of
          the project&apos;s that is pointed here.
        </p>
        <div className="mt-4">
          <DeploymentDomains
            projectId={project.id}
            deploymentId={deployment.id}
            domains={domains.map((entry) => ({
              id: entry.id,
              domain: entry.domain,
              deploymentId: entry.deploymentId ?? null,
            }))}
          />
        </div>
      </section>

      {/* The record of itself: the timeline, the numbers, what happened
          and why — and, while the cutover is in flight, its live state
          and the two moves a person can take. */}
      <DeploymentDiagnostics
        projectId={project.id}
        deploymentId={deployment.id}
        initial={deployment}
        logLines={logs?.split('\n').filter(Boolean).length ?? 0}
      />

      {/* The application's log */}
      <section>
        <div>
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            The application&rsquo;s log
          </h2>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            What it writes while it runs.
          </p>
        </div>
        <div className="mt-3">
          <DeploymentLiveLog
            projectSlug={project.slug}
            deploymentId={deployment.id}
          />
        </div>
      </section>

      {/* The build log */}
      <section>
        <div>
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            The build log
          </h2>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            What the build said, while it says it — and why it ended the
            way it ended.
          </p>
        </div>
        <div className="mt-3 space-y-3">
          <DeploymentEnvironmentPanel
            envValidation={deployment.envValidation}
            projectSlug={project.slug}
          />
          <DeploymentBuildSection
            projectId={project.id}
            deploymentId={deployment.id}
            initialStatus={deployment.status}
            initialLogs={logs ?? ''}
          />
        </div>
      </section>
    </div>
  );
}

function Row({ term, children }: { term: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4 py-2.5">
      <span className="text-xs text-zinc-500 dark:text-zinc-400">{term}</span>
      <span className="min-w-0 truncate text-right text-xs text-zinc-900 dark:text-zinc-100">
        {children}
      </span>
    </div>
  );
}
