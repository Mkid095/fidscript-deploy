'use client';

import { AlertTriangle, CheckCircle2, Settings } from 'lucide-react';
import Link from 'next/link';

import type { EnvValidationResult } from '@/lib/api/types';

/**
 * The environment gate's answer, read where the person is already looking.
 *
 * A deployment that did not pass its environment check ends here with the
 * reason — the variables that were missing, at which stage, and where they
 * were required — and the two doors out: set the values in the project's
 * environment, or read the gate itself. The report it renders is the
 * redacted one the platform stored: names and verdicts, never the values
 * the operator set, so the panel can sit on a public-looking page without
 * ever showing a secret it was not meant to.
 */
export function DeploymentEnvironmentPanel({
  envValidation,
  projectSlug,
}: {
  envValidation: EnvValidationResult | null | undefined;
  projectSlug: string;
}) {
  if (!envValidation) return null;

  if (envValidation.ok) {
    return (
      <div className="flex items-center gap-2 rounded-md border border-emerald-500/30 bg-emerald-500/5 px-4 py-3 text-xs text-emerald-600 dark:text-emerald-400">
        <CheckCircle2 className="h-4 w-4 shrink-0" />
        <span>
          Environment check passed
          {envValidation.warnings.length > 0
            ? ` — ${envValidation.warnings.length} note${
                envValidation.warnings.length === 1 ? '' : 's'
              }`
            : ''}
          .
        </span>
      </div>
    );
  }

  const misses = envValidation.errors;
  return (
    <div className="rounded-md border border-rose-500/30 bg-rose-500/5 px-4 py-4">
      <div className="flex items-start gap-2.5">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-500" />
        <div className="min-w-0">
          <h3 className="text-xs font-semibold text-rose-600 dark:text-rose-400">
            Environment not ready
          </h3>
          <p className="mt-0.5 text-xs leading-relaxed text-zinc-700 dark:text-zinc-300">
            The deployment stopped before it built — the gate found{' '}
            {misses.length} required variable{misses.length === 1 ? '' : 's'}{' '}
            unset, at gate &lsquo;{envValidation.gate}&rsquo;.
          </p>
        </div>
      </div>

      {misses.length > 0 ? (
        <ul className="mt-3 space-y-1.5">
          {misses.map((error, index) => (
            <li
              key={`${error.key ?? 'miss'}-${index}`}
              className="flex items-start gap-2 text-xs"
            >
              <code className="shrink-0 rounded bg-rose-500/10 px-1.5 py-0.5 font-mono text-[11px] text-rose-600 dark:text-rose-400">
                {error.key ?? 'environment'}
              </code>
              <span className="min-w-0 text-zinc-600 dark:text-zinc-400">
                {error.message}
              </span>
            </li>
          ))}
        </ul>
      ) : null}

      {envValidation.warnings.length > 0 ? (
        <p className="mt-3 text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
          {envValidation.warnings.length} note
          {envValidation.warnings.length === 1 ? '' : 's'} — the build would
          run without them.
        </p>
      ) : null}

      <div className="mt-4 flex flex-wrap gap-2">
        <Link
          href={`/projects/${projectSlug}/deployments/new`}
          className="inline-flex items-center gap-1.5 rounded-md border border-zinc-200 px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-800"
        >
          <Settings className="h-3.5 w-3.5" aria-hidden />
          Set the variables
        </Link>
        <Link
          href={`/projects/${projectSlug}/deployments`}
          className="inline-flex items-center gap-1.5 rounded-md border border-zinc-200 px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-800"
        >
          The environment gate
        </Link>
      </div>
    </div>
  );
}
