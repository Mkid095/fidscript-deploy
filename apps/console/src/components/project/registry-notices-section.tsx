'use client';

import { useState, useTransition } from 'react';
import { Bell, PackagePlus, RefreshCw, X } from 'lucide-react';

import type {
  PackageNoticeView,
  ProjectPackageAssignmentView,
} from '@/lib/api/project-registry';

import {
  answerPackageNoticeAction,
  syncProjectRegistryAction,
} from '@/app/(project)/projects/[projectId]/packages/actions';

import {
  CARD,
  DIVIDE,
  EMPTY,
  ERROR_BOX,
  SUB,
  TITLE,
  MONO,
  BTN,
  BTN_GHOST,
  BTN_PRIMARY,
} from './email-design';

/**
 * The questions the registry asked the project, and the chosen packages
 * with where each one stands.
 *
 * A notice is a question with three honest answers: take the package,
 * close this one, or stop asking about that package for this project —
 * and the last can be taken back. A chosen package is only "done" when
 * its version is what the running build carries, and the screen says
 * which of the two is true.
 */
export function RegistryNoticesSection({
  projectId,
  notices,
  assignments,
  hasConnection,
}: {
  projectId: string;
  notices: { pending: PackageNoticeView[]; answered: PackageNoticeView[] };
  assignments: ProjectPackageAssignmentView[];
  hasConnection: boolean;
}) {
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const answer = (noticeId: string, action: 'add' | 'dismiss' | 'ignore' | 'restore') => {
    setError(null);
    setNote(null);
    startTransition(async () => {
      const result = await answerPackageNoticeAction(projectId, noticeId, action);
      if (result.error) setError(result.error);
      else if (action !== 'restore') setNote('Saved.');
    });
  };

  const sync = () => {
    setError(null);
    setNote(null);
    startTransition(async () => {
      const result = await syncProjectRegistryAction(projectId);
      if (result.error) setError(result.error);
    });
  };

  const ignored = notices.answered.filter((n) => n.state === 'IGNORED');

  return (
    <section className={CARD}>
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-zinc-200 dark:border-zinc-800/80 px-6 py-4">
        <div>
          <h2 className={TITLE}>Dependencies &amp; notices</h2>
          <p className={`mt-0.5 ${SUB}`}>
            What the project chose, where each one stands, and the questions
            the registry has asked it.
          </p>
        </div>
        <button
          type="button"
          onClick={sync}
          disabled={pending}
          className={`${BTN} ${BTN_GHOST} px-3 py-1.5`}
        >
          <RefreshCw className="h-3.5 w-3.5" />
          <span>Read the registry now</span>
        </button>
      </div>

      {/* The chosen packages, and their state */}
      {assignments.length === 0 ? (
        <div className={`border-b border-zinc-200 dark:border-zinc-800/80 ${EMPTY}`}>
          Nothing is chosen yet. A chosen package appears here with what
          version its builds carry and what the registry now offers.
        </div>
      ) : (
        <div className={`border-b border-zinc-200 dark:border-zinc-800/80 ${DIVIDE} bg-transparent`}>
          {assignments.map((assignment) => (
            <div
              key={assignment.id}
              className="flex flex-wrap items-center justify-between gap-3 px-6 py-3 text-xs"
            >
              <div className="min-w-0 flex-1">
                <div className={`${MONO} font-semibold text-zinc-900 dark:text-zinc-100`}>
                  {assignment.packageName}
                </div>
                {assignment.lastError ? (
                  <div className="mt-0.5 text-rose-600 dark:text-rose-400">{assignment.lastError}</div>
                ) : null}
              </div>
              <div className="flex shrink-0 items-center gap-3">
                <span className={`${MONO} ${SUB}`}>
                  builds carry {assignment.installedVersion ?? 'not yet'}
                </span>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                    assignment.syncState === 'UPDATE_AVAILABLE'
                      ? 'bg-amber-500/10 text-amber-600 dark:text-amber-400'
                      : assignment.syncState === 'FAILED'
                        ? 'bg-rose-500/10 text-rose-600 dark:text-rose-400'
                        : 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                  }`}
                >
                  {assignment.syncState === 'UPDATE_AVAILABLE'
                    ? `update to ${assignment.latestVersion ?? 'a newer version'} waits`
                    : assignment.syncState === 'FAILED'
                      ? 'out of step'
                      : assignment.desiredVersionRange &&
                          assignment.desiredVersionRange !== (assignment.installedVersion ?? '')
                        ? 'next build carries it'
                        : 'in step'}
                </span>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* The questions, pending */}
      {notices.pending.length > 0 ? (
        <div className={`border-b border-zinc-200 dark:border-zinc-800/80 ${DIVIDE} bg-transparent`}>
          {notices.pending.map((notice) => (
            <div
              key={notice.id}
              className="flex flex-wrap items-center justify-between gap-3 px-6 py-3.5"
            >
              <div className="flex min-w-0 items-start gap-3">
                <Bell className="mt-0.5 h-4 w-4 shrink-0 text-orange-500" />
                <div className="min-w-0">
                  <div className="text-xs font-medium text-zinc-900 dark:text-zinc-100">
                    {notice.kind === 'NEW_PACKAGE' ? (
                      <>
                        A new package is available in your connected registry
                        account: <span className={MONO}>{notice.packageName}</span>
                      </>
                    ) : (
                      <>
                        <span className={MONO}>{notice.packageName}</span> moved to{' '}
                        <span className={MONO}>{notice.version}</span>
                      </>
                    )}
                  </div>
                  <div className={`mt-0.5 ${SUB}`}>
                    {notice.kind === 'NEW_PACKAGE'
                      ? 'Would you like to add it to this project?'
                      : 'Nothing has changed yet: an approved update ships with the next deployment you start.'}
                  </div>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <button
                  type="button"
                  onClick={() => answer(notice.id, 'add')}
                  disabled={pending}
                  className={`${BTN} ${BTN_PRIMARY} px-3 py-1`}
                >
                  <PackagePlus className="h-3 w-3" />
                  <span>Add to project</span>
                </button>
                <button
                  type="button"
                  onClick={() => answer(notice.id, 'dismiss')}
                  disabled={pending}
                  className={`${BTN} ${BTN_GHOST} px-3 py-1`}
                >
                  <X className="h-3 w-3" />
                  <span>Dismiss</span>
                </button>
                <button
                  type="button"
                  onClick={() => answer(notice.id, 'ignore')}
                  disabled={pending}
                  className={`${BTN} ${BTN_GHOST} px-3 py-1`}
                  title="Stop asking about this package for this project — it can be taken back later"
                >
                  <span>Not for this project</span>
                </button>
              </div>
            </div>
          ))}
        </div>
      ) : null}

      {/* The remembered no's, takeable back */}
      {ignored.length > 0 ? (
        <div className={`border-b border-zinc-200 dark:border-zinc-800/80 ${DIVIDE} bg-transparent`}>
          {ignored.map((notice) => (
            <div
              key={notice.id}
              className="flex flex-wrap items-center justify-between gap-3 px-6 py-2.5 text-xs"
            >
              <span className={`${MONO} text-zinc-500 dark:text-zinc-400`}>
                {notice.packageName}
              </span>
              <span className={SUB}>No longer asked about</span>
              <button
                type="button"
                onClick={() => answer(notice.id, 'restore')}
                disabled={pending}
                className={`${BTN} ${BTN_GHOST} px-3 py-1`}
              >
                <span>Ask again</span>
              </button>
            </div>
          ))}
        </div>
      ) : null}

      {notices.pending.length === 0 && ignored.length === 0 && assignments.length === 0 ? (
        <div className={EMPTY}>
          {hasConnection
            ? 'No open questions. When the registry offers something new, it is asked here first.'
            : 'Connect a registry account and the questions it asks will land here.'}
        </div>
      ) : null}

      {note ? <div className="px-6 py-2.5 text-[11px] text-emerald-600 dark:text-emerald-400">{note}</div> : null}
      {error ? <div className={`mx-6 mb-6 ${ERROR_BOX}`}>{error}</div> : null}
    </section>
  );
}
