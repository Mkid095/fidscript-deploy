import Link from 'next/link';
import { redirect } from 'next/navigation';

import {
  getInstantApp,
  getProject,
  getProjectEnvVars,
  getProjectMembers,
  getProjectResources,
} from '@/lib/api/project';
import { ErrorState } from '@/components/ui/feedback';
import { ProjectGeneralForm } from '@/components/project/project-general-form';
import { ProjectShapeSection } from '@/components/project/project-shape-section';
import { ProjectCapabilities } from '@/components/project/project-capabilities';
import { ProjectEnvVars } from '@/components/project/project-env-vars';
import { ProjectDangerZone } from '@/components/project/project-danger-zone';

export const metadata = { title: 'Settings' };

/**
 * The project's settings.
 *
 * Everything here is a **real** setting on a real project. What the
 * platform cannot yet do is said plainly, rather than dressed up.
 *
 * Two columns: the work — what the project is called and what it is — on
 * the left; the people, the variables and the ways out beside it.
 */
export default async function ProjectSettingsPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;

  const project = await getProject(projectId).catch(() => null);
  if (!project) redirect('/projects');

  const role = (project.role ?? 'viewer').toLowerCase();
  if (role !== 'owner' && role !== 'admin') {
    return (
      <div className="mx-auto max-w-7xl space-y-6 px-6 py-8 lg:px-10">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
            Settings
          </h1>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
            {project.name}
          </p>
        </div>
        <section className="p-6 rounded-lg border border-zinc-200 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/40">
          <ErrorState
            title="This is not your settings to change"
            message="Only the owner and the admins of a project can change it."
          />
        </section>
      </div>
    );
  }

  const [instant, members, envVars, resources] = await Promise.all([
    getInstantApp(project.id).catch(() => null),
    getProjectMembers(project.id).catch(() => []),
    getProjectEnvVars(project.id).catch(() => []),
    getProjectResources(project.id).catch(() => ({
      databases: 0,
      functions: 0,
      deployments: 0,
      domains: 0,
      emailDomains: 0,
    })),
  ]);

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-6 py-8 lg:px-10">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
          Settings
        </h1>
        <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
          Identity, project shape, encrypted environment variables, and
          lifecycle controls.
        </p>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Left: what the project is */}
        <div className="xl:col-span-6 space-y-6">
          <section className="p-6 rounded-lg border border-zinc-200 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/40 space-y-4">
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              General
            </h2>
            <ProjectGeneralForm
              projectId={project.id}
              name={project.name}
              description={project.description ?? ''}
              slug={project.slug}
            />
          </section>

          <ProjectShapeSection
            projectId={project.id}
            shape={project.shape ?? 'DEPLOYMENT'}
            deploymentOn={project.deploymentOn ?? true}
            instant={instant}
            projectSlug={project.slug}
          />

          <ProjectCapabilities
            emailDomains={resources.emailDomains}
            projectSlug={project.slug}
          />
        </div>

        {/* Right: the people, the variables, the ways out */}
        <div className="xl:col-span-6 space-y-6">
          <section className="p-6 rounded-lg border border-zinc-200 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/40 flex items-center justify-between gap-4">
            <div>
              <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                Members
              </h2>
              <p className="text-xs text-zinc-500 dark:text-zinc-400 tabular-nums">
                {members.length} member{members.length === 1 ? '' : 's'} in
                this project.
              </p>
            </div>
            <Link
              href={`/projects/${project.slug}/members`}
              className="px-3.5 py-1.5 text-xs font-medium rounded-md border border-zinc-200 dark:border-zinc-800 hover:bg-zinc-50 dark:hover:bg-zinc-800 transition-colors"
            >
              Manage members
            </Link>
          </section>

          <ProjectEnvVars variables={envVars} />

          <ProjectDangerZone
            projectId={project.id}
            name={project.name}
            status={project.status}
          />
        </div>
      </div>
    </div>
  );
}
