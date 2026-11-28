import { redirect } from 'next/navigation';

import { getProject } from '@/lib/api/project';
import {
  getProjectRegistryCatalogue,
  getProjectRegistryNotices,
  getProjectRegistryOverview,
} from '@/lib/api/project-registry';
import { RegistryAccountsSection } from '@/components/project/registry-accounts-section';
import { RegistryCatalogueSection } from '@/components/project/registry-catalogue-section';
import { RegistryConfigSection } from '@/components/project/registry-config-section';
import { RegistryNoticesSection } from '@/components/project/registry-notices-section';

export const metadata = { title: 'Packages' };

/**
 * The registry, at project level.
 *
 * The registry is the platform's — one for every project. What is the
 * project's is the choice: which account is connected, which packages this
 * project uses, and what happens when one of them updates. A connection is
 * a fact with a date, not a badge; an assignment is a button, not a side
 * effect; and the running app only ever carries what the project chose.
 */
export default async function ProjectPackagesPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;

  const project = await getProject(projectId).catch(() => null);
  if (!project) redirect('/projects');

  const [overview, catalogue, notices] = await Promise.all([
    getProjectRegistryOverview(project.id).catch(() => null),
    getProjectRegistryCatalogue(project.id).catch(() => null),
    getProjectRegistryNotices(project.id).catch(() => null),
  ]);

  if (!overview) {
    return (
      <div className="mx-auto max-w-7xl space-y-6 px-6 py-8 lg:px-10">
        <PageHeader projectName={project.name} />
        <div className="rounded-lg border border-dashed border-zinc-200 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/40 p-10 text-center space-y-2">
          <div className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
            The project registry is not available on this platform build
          </div>
          <p className="text-xs text-zinc-500 dark:text-zinc-400 max-w-md mx-auto">
            The registry endpoints are newer than the API that is running.
            The registry itself still answers at{' '}
            <code className="font-mono">registry</code> of the platform
            domain; this screen comes back when the platform is updated.
          </p>
        </div>
      </div>
    );
  }

  const activeConnections = overview.connections.filter(
    (connection) => connection.state !== 'DISCONNECTED',
  );
  const cataloguePackages = catalogue?.packages ?? [];
  const assignedPackages = overview.assignments.packages;
  const scopes = [
    ...new Set(cataloguePackages.map((entry) => entry.scope).filter(Boolean)),
  ].sort();

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-6 py-8 lg:px-10">
      <PageHeader projectName={project.name} />

      {/* The registry, at a glance */}
      <div className="grid grid-cols-2 border border-zinc-200 rounded-lg bg-white sm:grid-cols-4 divide-y divide-zinc-200 sm:divide-y-0 sm:divide-x dark:border-zinc-800/80 dark:bg-zinc-900/40 dark:divide-zinc-800/80">
        <GlossCell
          label="Accounts connected"
          value={String(activeConnections.length)}
          detail={
            activeConnections.length > 0
              ? activeConnections[0].account.name
              : 'none yet'
          }
        />
        <GlossCell
          label="Packages assigned"
          value={String(overview.assignments.total)}
          detail={
            overview.assignments.total > 0
              ? 'to this project'
              : 'nothing chosen yet'
          }
        />
        <GlossCell
          label="Updates available"
          value={String(overview.assignments.updatesAvailable)}
          detail="on assigned packages"
        />
        <GlossCell
          label="Notices waiting"
          value={String(overview.notices.pending)}
          detail={
            overview.notices.pending > 0 ? 'on the project' : 'all clear'
          }
        />
      </div>

      <RegistryAccountsSection
        projectId={project.id}
        connections={overview.connections}
        revocation={overview.revocation}
        defaultOpen={activeConnections.length === 0}
      />

      <RegistryCatalogueSection
        projectId={project.id}
        catalogue={cataloguePackages}
        registryUrl={overview.registryUrl}
        hasConnection={activeConnections.length > 0}
      />

      <RegistryNoticesSection
        projectId={project.id}
        notices={
          notices ?? {
            pending: [],
            answered: [],
          }
        }
        assignments={assignedPackages}
        hasConnection={activeConnections.length > 0}
      />

      <RegistryConfigSection
        projectName={project.name}
        projectSlug={project.slug}
        registryUrl={overview.registryUrl}
        tokenUrl={overview.tokenUrl}
        assignedPackages={assignedPackages.map((entry) => entry.packageName)}
        scopes={scopes}
      />

      {/* Publish — the way a package leaves this machine */}
      <PublishSection registryUrl={overview.registryUrl} />
    </div>
  );
}

function PageHeader({ projectName }: { projectName: string }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
          Registry
        </h1>
        <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
          {projectName}&rsquo;s own slice of the platform registry: the
          connected accounts, the packages this project uses, and how they
          keep in step.
        </p>
      </div>
    </div>
  );
}

function GlossCell({
  label,
  value,
  detail,
}: {
  label: string;
  value: string;
  detail: string;
}) {
  return (
    <div className="p-4">
      <div className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
        {label}
      </div>
      <div className="mt-1 text-xl font-semibold font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
        {value}
      </div>
      <div className="mt-0.5 truncate text-[11px] font-mono text-zinc-500 dark:text-zinc-400">
        {detail}
      </div>
    </div>
  );
}

/**
 * Publishing, the way it actually happens: from the machine, with the
 * token from the environment. The registry answers to the npm protocol —
 * there is no publishing button on this screen, and none is pretending
 * there is.
 */
function PublishSection({ registryUrl }: { registryUrl: string }) {
  const steps = [
    {
      title: 'Log in once',
      command: `npm login --registry ${registryUrl}`,
    },
    {
      title: 'Publish the artifact',
      command: 'npm publish --registry ' + registryUrl,
    },
    {
      title: 'Or from the CLI',
      command: 'fidscript registry publish',
    },
  ];
  return (
    <section className="p-6 rounded-lg border border-zinc-200 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/40 space-y-4">
      <div>
        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          Publish
        </h2>
        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          How a package leaves this machine.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
        {steps.map((step, index) => (
          <div
            key={step.title}
            className="p-4 rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50/60 dark:bg-zinc-950/60 space-y-2"
          >
            <div className="font-semibold text-zinc-900 dark:text-zinc-100">
              {index + 1}. {step.title}
            </div>
            <pre className="font-mono text-[11px] text-zinc-600 dark:text-zinc-300 overflow-x-auto whitespace-pre-wrap break-all">
              {step.command}
            </pre>
          </div>
        ))}
      </div>

      <p className="text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
        The token is read from the environment —{' '}
        <code className="font-mono">FIDSCRIPT_REGISTRY_TOKEN</code> or{' '}
        <code className="font-mono">NPM_TOKEN</code> — so a CI job
        publishes without ever holding it in a file. A published version is
        immutable: a new version is a new number, and the registry says so
        when the number is taken.
      </p>
    </section>
  );
}
