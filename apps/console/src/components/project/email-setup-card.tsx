'use client';

import Link from 'next/link';

import { CARD, P, SUB, TITLE } from './email-design';

export type EmailTabId =
  | 'domains'
  | 'mailboxes'
  | 'sending'
  | 'messages';

export interface SetupStep {
  id: string;
  label: string;
  done: boolean;
  go: EmailTabId;
  /**
   * Where the step lives, when it is not this page. A step with `href`
   * leaves the email screen for another place in the project (the domains
   * page, where the one domain is chosen); without it, pressing the step
   * scrolls to its section here.
   */
  href?: string;
}

/**
 * The setup progress.
 *
 * The six things that have to be true before the project's mail works, each
 * computed from what the platform really has — never assumed. A step the
 * workbench has not finished reads as open, and pressing one scrolls to the
 * section that does it.
 */
export function EmailSetupCard({
  projectId,
  steps,
  onGo,
}: {
  projectId: string;
  steps: SetupStep[];
  onGo: (tab: EmailTabId) => void;
}) {
  const doneCount = steps.filter((step) => step.done).length;
  const next = steps.find((step) => !step.done);

  return (
    <section className={`${CARD} ${P}`}>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0">
          <h2 className={TITLE}>Setup</h2>
          <p className={`mt-0.5 ${SUB}`}>
            {next ? `Next: ${next.label.toLowerCase()}.` : 'Everything is set up.'}
          </p>
        </div>
        <span className={`shrink-0 text-xs font-mono tabular-nums ${SUB}`}>
          {doneCount} of {steps.length}
        </span>
      </div>

      <div className="mt-4">
        <div
          className="h-1.5 overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-800"
          role="progressbar"
          aria-valuenow={doneCount}
          aria-valuemax={steps.length}
          aria-label="Setup progress"
        >
          <div
            className="h-full rounded-full bg-orange-500 transition-[width] duration-300"
            style={{ width: `${(doneCount / steps.length) * 100}%` }}
          />
        </div>
      </div>

      <ol className="mt-3 grid gap-1 sm:grid-cols-2 lg:grid-cols-3">
        {steps.map((step) => {
          const stepClasses = `flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-zinc-50 dark:hover:bg-zinc-800 ${
            step.done
              ? 'text-emerald-600 dark:text-emerald-400'
              : step.id === next?.id
                ? 'font-medium text-zinc-900 dark:text-zinc-100'
                : 'text-zinc-500 dark:text-zinc-400'
          }`;
          const marker = (
            <span
              aria-hidden="true"
              className={
                step.done
                  ? 'text-emerald-500 dark:text-emerald-400'
                  : step.id === next?.id
                    ? 'text-orange-500'
                    : 'text-zinc-300 dark:text-zinc-600'
              }
            >
              {step.done ? '✓' : '·'}
            </span>
          );
          return (
            <li key={step.id}>
              {step.href ? (
                <Link href={step.href} className={stepClasses}>
                  {marker}
                  {step.label}
                </Link>
              ) : (
                <button
                  type="button"
                  onClick={() => onGo(step.go)}
                  className={stepClasses}
                >
                  {marker}
                  {step.label}
                </button>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
