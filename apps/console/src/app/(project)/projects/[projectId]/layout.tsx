import { redirect } from 'next/navigation';

import { getProject, getProjectResources } from '@/lib/api/project';
import { sessionUser } from '@/lib/api/platform';
import { getDeployments, liveDeployment } from '@/lib/api/resources';
import { buildProjectMenu, type ProjectRole } from '@/lib/project/menu';
import { ProjectSidebar } from '@/components/project/project-sidebar';
import { ProjectTopbar } from '@/components/project/project-topbar';
import { ResponsiveSidebar } from '@/components/shell/responsive-sidebar';

/**
 * The project console.
 *
 * Its menu is **derived** — from the project's shape, its capabilities, what
 * it actually has, and what this person may use. Nothing here is a fixed
 * list of fourteen items.
 *
 * The shell is two columns that each scroll on their own: the menu stays
 * where it is, and the work scrolls beside it.
 */
export default async function ProjectLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;

  const [user, project] = await Promise.all([
    sessionUser().catch(() => null),
    getProject(projectId).catch(() => null),
  ]);
  if (!project) redirect('/projects');

  // The last-viewed place is not stamped here — Next refuses a cookie write
  // from a layout ("Cookies can only be modified in a Server Action or
  // Route Handler"), and the middleware stamps it on the way out instead,
  // where the slug is right there in the path.

  const resources = await getProjectResources(project.id).catch(() => ({
    databases: 0,
    functions: 0,
    deployments: 0,
    domains: 0,
    emailDomains: 0,
  }));

  const role = (project.role ?? 'viewer').toLowerCase() as ProjectRole;
  const projectPath = `/projects/${project.slug}`;
  const items = buildProjectMenu({
    projectPath,
    shape: project.shape ?? 'DEPLOYMENT',
    deploymentOn: project.deploymentOn ?? true,
    capabilities: {
      // Email and packages are capabilities, not contents: the menu offers
      // the door and the page says what is inside it. A project without a
      // mail domain still gets the item — the page is where it adds one.
      // (Gating the door on the room being furnished made the capability
      // unreachable for a new project.) The platform keeps no WhatsApp
      // instances yet.
      email: true,
      whatsapp: false,
      packages: true,
    },
    resources: {
      functions: resources.functions,
      databases: resources.databases,
      deployments: resources.deployments,
      domains: resources.domains,
    },
    role,
  });

  // What is up on the platform right now, for the top bar's live chip —
  // the newest successful deployment, not the build lock.
  const deployments = await getDeployments(project.id).catch(() => []);
  const live = liveDeployment(deployments);
  const is = (s: string | null | undefined, w: string) => (s ?? '').toUpperCase() === w;
  const inFlight = deployments.some((d) =>
    ['QUEUED', 'PENDING', 'BUILDING', 'DEPLOYING'].some((s) => is(d.status, s)),
  );
  let liveUrl: string | null = null;
  let liveState: 'live' | 'building' | 'none' = 'none';
  if (live) {
    liveUrl = live.deploymentUrl;
    liveState = 'live';
  } else if (inFlight) {
    liveState = 'building';
  }

  return (
    <div className="flex h-screen overflow-hidden bg-zinc-50 dark:bg-zinc-950">
      <ResponsiveSidebar>
        <ProjectSidebar
          projectName={project.name}
          projectStatus={project.status}
          projectSlug={project.slug}
          items={items}
          userEmail={user?.email ?? ''}
          userName={user?.name ?? null}
        />
      </ResponsiveSidebar>
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <ProjectTopbar
          projectName={project.name}
          projectSlug={project.slug}
          liveUrl={liveUrl}
          liveState={liveState}
        />
        <main className="scroll-area flex-1 overflow-y-auto">{children}</main>
      </div>
    </div>
  );
}
