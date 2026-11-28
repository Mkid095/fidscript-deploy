'use client';

import { useEffect } from 'react';

import Link from 'next/link';

/**
 * What lands on the initializer when the project already has one.
 *
 * The project has a deployment already — new deployments update it, they
 * do not create a second one. The screen says so, gives the plain way
 * back to the deployment (its history, its current version, the rollback),
 * and moves the person there.
 */
export function DeploymentAlreadyInitialized({
  backHref,
}: {
  backHref: string;
}) {
  useEffect(() => {
    const timer = setTimeout(() => {
      window.location.replace(backHref);
    }, 3000);
    return () => clearTimeout(timer);
  }, [backHref]);

  return (
    <section className="rounded-lg border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-zinc-900/40">
      <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
        This project has already been initialized with a deployment.
      </h2>
      <p className="mt-1 text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
        New deployments will update the existing project deployment rather
        than create a separate one.
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Link
          href={backHref}
          className="rounded-md bg-orange-500 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-orange-600"
        >
          Back to the deployments
        </Link>
        <Link
          href={backHref}
          className="text-xs text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
        >
          The current production, the next version, the history, the
          rollback.
        </Link>
      </div>
    </section>
  );
}
