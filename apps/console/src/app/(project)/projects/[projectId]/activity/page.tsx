import { redirect } from 'next/navigation';

import { getProject } from '@/lib/api/project';
import { getProjectEvents } from '@/lib/api/resources';
import { ActivityExplorer } from '@/components/project/activity-explorer';

export const metadata = { title: 'Activity' };

/**
 * What has happened in this project.
 *
 * The feed the API keeps — every change in here was made by somebody.
 * The volume is counted from those events, and each line is the
 * platform's own word for what it recorded.
 */
export default async function ProjectActivityPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;

  const project = await getProject(projectId).catch(() => null);
  if (!project) redirect('/projects');

  const events = await getProjectEvents(project.id).catch(() => []);

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-6 py-8 lg:px-10">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
          Activity
        </h1>
        <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
          Everything that has happened here.
        </p>
      </div>

      <ActivityExplorer events={events} />
    </div>
  );
}
