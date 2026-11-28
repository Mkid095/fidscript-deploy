import { redirect } from 'next/navigation';

import { getProject, getProjectMembers } from '@/lib/api/project';
import { ProjectInviteForm } from '@/components/project/project-invite-form';

export const metadata = { title: 'Members' };

/**
 * The project's members.
 *
 * The people the API says are in it, and the way to bring somebody else in.
 */
export default async function ProjectMembersPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;

  const project = await getProject(projectId).catch(() => null);
  if (!project) redirect('/projects');

  const role = (project.role ?? 'viewer').toLowerCase();
  const canInvite = role === 'owner' || role === 'admin';

  const members = await getProjectMembers(project.id).catch(() => []);

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-6 py-8 lg:px-10">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
          Members
        </h1>
        <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400 tabular-nums">
          {members.length + 1} in this project, including the owner.
        </p>
      </div>

      {/* Who is here */}
      <section className="overflow-hidden rounded-lg border border-zinc-200 bg-white dark:border-zinc-800/80 dark:bg-zinc-900/40">
        <div className="border-b border-zinc-200 px-6 py-4 dark:border-zinc-800/80">
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            Who is here
          </h2>
        </div>

        {members.length === 0 ? (
          <div className="px-6 py-6 text-center">
            <div className="text-xs font-medium text-zinc-900 dark:text-zinc-100">
              Only you
            </div>
            <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
              Nobody else has been brought in yet.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-zinc-200 dark:divide-zinc-800/80">
            {members.map((member) => (
              <div
                key={member.id}
                className="flex flex-wrap items-center justify-between gap-4 px-6 py-3.5 text-xs"
              >
                <div className="min-w-0">
                  <div className="font-semibold text-zinc-900 dark:text-zinc-100">
                    {member.user.name ?? member.user.email}
                  </div>
                  <div className="mt-0.5 font-mono text-zinc-500 dark:text-zinc-400">
                    {member.user.email}
                  </div>
                </div>

                <div className="shrink-0 font-mono text-zinc-600 dark:text-zinc-300">
                  {member.role.toLowerCase()}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Invite somebody */}
      {canInvite ? (
        <section className="space-y-5 rounded-lg border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-zinc-900/40">
          <div>
            <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              Invite somebody
            </h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              They get a link that is valid for seven days.
            </p>
          </div>
          <ProjectInviteForm projectId={project.id} />
        </section>
      ) : (
        <section className="rounded-lg border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-zinc-900/40">
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            Only the owner and the admins can invite
          </h2>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            Ask one of them to bring somebody in.
          </p>
        </section>
      )}
    </div>
  );
}
