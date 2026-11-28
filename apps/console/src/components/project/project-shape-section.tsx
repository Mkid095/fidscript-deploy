import Link from 'next/link';

import { ProjectShapeForm } from '@/components/project/project-shape-form';
import type { InstantApp, ProjectShape } from '@/lib/api/types';

/**
 * "What this project is".
 *
 * The shape, the deployment switch, and the state of the backend that
 * belongs to it. The shape form is a client component; the backend's state
 * was read on the server, so it is real.
 */
export function ProjectShapeSection({
  projectId,
  shape,
  deploymentOn,
  instant,
  projectSlug,
}: {
  projectId: string;
  shape: ProjectShape;
  deploymentOn: boolean;
  instant: {
    available: boolean;
    dashboardUrl: string | null;
    app: InstantApp | null;
  } | null;
  projectSlug: string;
}) {
  const wantsBackend = shape === 'BACKEND' || shape === 'BOTH';

  return (
    <section className="p-6 rounded-lg border border-zinc-200 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/40 space-y-4">
      <div>
        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          What this project is
        </h2>
        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          The shape decides what this project has. The menu follows it.
        </p>
      </div>

      <ProjectShapeForm
        projectId={projectId}
        shape={shape}
        deploymentOn={deploymentOn}
      />

      <div className="pt-4 border-t border-zinc-200 dark:border-zinc-800/80">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
              Linked backend
            </p>
            {wantsBackend && instant?.app ? (
              <p className="mt-0.5 font-mono text-xs text-zinc-500 dark:text-zinc-400">
                {instant.app.title} {instant.app.appId}
              </p>
            ) : wantsBackend ? (
              <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                {instant?.available
                  ? 'Not provisioned yet. Save the shape and it is created.'
                  : 'The platform holds no Instant credential, so no backend can be created yet.'}
              </p>
            ) : (
              <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                This project has no backend. If it had one, the app and its
                data would be kept.
              </p>
            )}
          </div>

          {wantsBackend && instant?.app ? (
            <div className="flex items-center gap-3">
              <span className="text-xs font-medium text-emerald-600 dark:text-emerald-400">
                {instant.app.status}
              </span>
              {instant.dashboardUrl ? (
                <a
                  href={instant.dashboardUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="text-xs font-medium text-orange-600 dark:text-orange-400 hover:underline"
                >
                  Open the console
                </a>
              ) : null}
            </div>
          ) : wantsBackend ? (
            <Link
              href={`/projects/${projectSlug}/databases`}
              className="text-xs font-medium text-orange-600 dark:text-orange-400 hover:underline"
            >
              Provision the backend
            </Link>
          ) : null}
        </div>
      </div>
    </section>
  );
}
