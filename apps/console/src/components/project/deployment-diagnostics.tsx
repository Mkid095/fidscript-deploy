'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import type { ReactNode } from 'react';

import { browserApi } from '@/lib/api/browser';
import {
  cancelDeploymentAction,
  finalizeDeploymentAction,
  retryDeploymentAction,
} from '@/app/(project)/projects/[projectId]/deployments/actions';
import { useRouter } from 'next/navigation';
import type { Deployment } from '@/lib/api/resources';

/**
 * The diagnostics of one deployment, read from the row's own record.
 *
 * The timeline, the statistics and the "what happened and why" panel all
 * read the same thing: the `stageLog` the queue wrote on every
 * transition, and the fields it wrote beside it. Nothing here is guessed
 * — a stage with no entry in the log says so, instead of pretending it
 * was instant.
 */
const TERMINAL = new Set([
  'SUCCESS',
  'FAILED',
  'STOPPED',
  'CANCELLED',
  'SUPERSEDED',
  'ROLLED_BACK',
]);

function fmtDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

/** One stage, as the timeline records it: when it began, when it ended
 * (the next entry's start), how long, and which colour says which. */
interface TimelineStep {
  stage: string;
  start: Date;
  end: Date | null;
  durationMs: number | null;
  state: 'done' | 'active' | 'failed' | 'superseded' | 'cancelled';
}

function timelineOf(deployment: Deployment): TimelineStep[] {
  const log = deployment.stageLog ?? [];
  if (!log.length) return [];
  const now = Date.now();
  const terminalStage = log[log.length - 1].stage;
  return log.map((entry, i) => {
    const start = new Date(entry.at);
    const next = log[i + 1];
    const end = next ? new Date(next.at) : null;
    const durationMs = end ? end.getTime() - start.getTime() : null;
    let state: TimelineStep['state'] = 'done';
    if (!end) {
      state =
        terminalStage === 'failed'
          ? 'failed'
          : terminalStage === 'superseded'
            ? 'superseded'
            : terminalStage === 'cancelled'
              ? 'cancelled'
              : 'active';
    }
    if (i === log.length - 1 && !TERMINAL.has(deployment.status.toUpperCase()) && state === 'active') {
      // In flight: how long it has been in this stage, as of the read.
      return {
        stage: entry.stage,
        start,
        end: null,
        durationMs: now - start.getTime(),
        state: 'active',
      };
    }
    return { stage: entry.stage, start, end, durationMs, state };
  });
}

const STEP_LABEL: Record<string, string> = {
  waiting: 'Waiting in queue',
  building: 'Building',
  deploying: 'Cutover',
  complete: 'Complete',
  failed: 'Failed',
  superseded: 'Superseded',
  cancelled: 'Cancelled',
};

function stepColour(state: TimelineStep['state']): string {
  switch (state) {
    case 'done':
      return 'bg-emerald-500';
    case 'active':
      return 'bg-orange-500';
    case 'failed':
      return 'bg-rose-500';
    case 'superseded':
      return 'bg-amber-500';
    case 'cancelled':
      return 'bg-zinc-400';
  }
}

function stepWord(state: TimelineStep['state']): string {
  switch (state) {
    case 'done':
      return '';
    case 'active':
      return 'in progress';
    case 'failed':
      return 'where it stopped';
    case 'superseded':
      return 'overtaken here';
    case 'cancelled':
      return 'stopped here';
  }
}

/**
 * The execution timeline: waiting → building → deploying → complete,
 * read off the row's own record. An in-flight row shows its elapsed; a
 * superseded or cancelled row stops its line at the event, with the
 * reason beside it.
 */
export function DeploymentTimeline({ deployment }: { deployment: Deployment }) {
  const steps = timelineOf(deployment);
  if (steps.length === 0) {
    return (
      <p className="text-xs text-zinc-500 dark:text-zinc-400">
        The timeline is written as the deployment moves — it is empty while
        the row has not left the queue.
      </p>
    );
  }
  return (
    <ol className="flex flex-col gap-0">
      {steps.map((step, i) => {
        const last = i === steps.length - 1;
        const active = step.state === 'active';
        return (
          <li key={i} className="relative flex gap-3">
            {!last ? (
              <span className="absolute left-[5px] top-4 h-full w-px bg-zinc-200 dark:bg-zinc-700" />
            ) : null}
            <span
              className={`relative z-10 mt-1.5 size-2.5 shrink-0 rounded-full ${stepColour(step.state)} ${
                active ? 'animate-pulse' : ''
              }`}
            />
            <div className={`flex-1 ${last ? 'pb-0' : 'pb-4'}`}>
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="text-xs font-medium text-zinc-900 dark:text-zinc-100">
                  {STEP_LABEL[step.stage] ?? step.stage}
                </span>
                <span className="font-mono text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
                  {step.durationMs != null
                    ? fmtDuration(step.durationMs)
                    : '—'}
                  {active ? ' so far' : ''}
                </span>
              </div>
              <div className="mt-0.5 font-mono text-[11px] text-zinc-400 dark:text-zinc-500">
                {step.start.toLocaleString('en-US')}
                {step.end ? ` → ${step.end.toLocaleString('en-US')}` : ''}
              </div>
              {step.state !== 'done' && step.state !== 'active' ? (
                <div className="mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                  {stepWord(step.state)}
                  {deployment.failureReason ? ` — ${deployment.failureReason}` : ''}
                </div>
              ) : null}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/**
 * The statistics, all from persisted data — a figure the record does not
 * carry is a "—" with the reason, never a guess.
 */
export function DeploymentStats({
  deployment,
  logLines,
}: {
  deployment: Deployment;
  logLines: number;
}) {
  const stageLog = deployment.stageLog ?? [];
  const byStage = (stage: string) =>
    stageLog.find((entry) => entry.stage === stage);
  const created = new Date(deployment.createdAt).getTime();

  // Queue wait: from the row's own existence to its first real work.
  const buildStart = byStage('building')?.at ?? deployment.startedAt;
  const queueWaitMs = buildStart
    ? new Date(buildStart).getTime() - created
    : null;

  // The cutover: from DEPLOYING to its end, when the row reached one.
  const deployStart = byStage('deploying')?.at;
  const deployEnd =
    byStage('complete')?.at ?? byStage('failed')?.at ?? byStage('superseded')?.at ?? byStage('cancelled')?.at;
  const deployMs =
    deployStart && deployEnd
      ? new Date(deployEnd).getTime() - new Date(deployStart).getTime()
      : null;

  const last = stageLog[stageLog.length - 1];
  const totalMs =
    deployment.completedAt != null || last
      ? new Date(
          deployment.completedAt ?? (last ? last.at : undefined) ?? new Date(),
        ).getTime() -
        created
      : null;

  const env = deployment.envValidation;
  const errors = env ? env.errors?.length ?? 0 : 0;
  const warnings = env ? env.warnings?.length ?? 0 : 0;

  const items: Array<{ label: string; value: string | null; hint?: string }> = [
    {
      label: 'Queue wait',
      value: queueWaitMs != null ? fmtDuration(queueWaitMs) : null,
      hint: queueWaitMs == null ? 'the build has not started' : undefined,
    },
    {
      label: 'Build',
      value:
        deployment.buildDurationMs != null
          ? fmtDuration(deployment.buildDurationMs)
          : null,
      hint:
        deployment.buildDurationMs == null ? 'no build has run yet' : undefined,
    },
    {
      label: 'Cutover',
      value: deployMs != null ? fmtDuration(deployMs) : null,
      hint: deployMs == null ? 'the cutover has not ended' : undefined,
    },
    {
      label: 'Total',
      value: totalMs != null ? fmtDuration(totalMs) : null,
      hint: totalMs == null ? 'still in flight' : undefined,
    },
    {
      label: 'Environment',
      value: env ? `${warnings ? `${warnings} warning${warnings === 1 ? '' : 's'}` : 'clean'}` : null,
      hint: env && errors ? `${errors} error${errors === 1 ? '' : 's'}` : env ? undefined : 'the gate has not run',
    },
    { label: 'Log lines', value: logLines ? String(logLines) : '0' },
  ];

  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-3">
      {items.map((item) => (
        <div key={item.label}>
          <dt className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
            {item.label}
          </dt>
          <dd className="mt-0.5 font-mono text-xs tabular-nums text-zinc-900 dark:text-zinc-100">
            {item.value ?? '—'}
          </dd>
          {item.hint ? (
            <dd className="text-[11px] text-zinc-400 dark:text-zinc-500">
              {item.hint}
            </dd>
          ) : null}
        </div>
      ))}
    </dl>
  );
}

/**
 * The queue's own account of the row: where it came from, why it waited,
 * what it was behind, what happened, and what happens next.
 */
export function DiagnosticsPanel({ deployment }: { deployment: Deployment }) {
  const upper = deployment.status.toUpperCase();
  const rows: Array<{ term: string; body: ReactNode }> = [
    {
      term: 'Trigger',
      body:
        deployment.triggerSource ? (
          <span>
            {deployment.triggerSource}
            {deployment.retriedFrom ? (
              <> — a retry of <span className="font-mono">{deployment.retriedFrom.slice(0, 8)}</span></>
            ) : null}
          </span>
        ) : (
          '—'
        ),
    },
    {
      term: 'Why it waited',
      body:
        upper === 'QUEUED' || upper === 'PENDING'
          ? deployment.waitingFor
            ? `The lane is held by ${deployment.waitingFor.deploymentId.slice(0, 8)} (${deployment.waitingFor.status}) — the queue holds, it does not reject.`
            : 'The lane is free — the next queue tick starts this build.'
          : deployment.supersededBy
            ? 'A newer commit arrived before this one started; the queue coalesces to the newest.'
            : '—',
    },
    {
      term: 'Outcome',
      body:
        // A settled success row may still carry the queue's old "waiting
        // for …" line — it is no longer true, so only settled non-success
        // states read their recorded reason.
        (['FAILED', 'CANCELLED', 'SUPERSEDED', 'ROLLED_BACK', 'STOPPED'].includes(upper)
          ? deployment.failureReason
          : null) ??
        (upper === 'SUCCESS'
          ? 'The build ran, the cutover completed, the lane moved on.'
          : upper === 'CANCELLED'
            ? 'Stopped by the operator; the queue behind it moved.'
            : '—'),
    },
  ];

  let next: string | null = null;
  if (upper === 'SUCCESS') next = 'This version is the one the lane moved to; later pushes build on top of it.';
  else if (upper === 'FAILED') next = 'Nothing else moves to it: retry the deployment, or a newer push will build ahead of it.';
  else if (upper === 'SUPERSEDED') next = `Commit ${deployment.supersededBy?.slice(0, 8) ?? 'the newer one'} ships instead of this one.`;
  else if (upper === 'CANCELLED') next = 'The lane is free; whatever waited behind it moves.';
  else if (upper === 'QUEUED' || upper === 'PENDING')
    next = 'It is holding the queue; the build starts when the lane frees up.';
  else if (upper === 'BUILDING') next = 'The build is running; the cutover follows when it is done.';
  else if (upper === 'DEPLOYING')
    next = 'The cutover is in flight — watch it below, cancel it, or force it to finish.';

  return (
    <div>
      <dl className="divide-y divide-zinc-200 dark:divide-zinc-800/80">
        {rows.map((row) => (
          <div key={row.term} className="py-2.5">
            <div className="flex items-center justify-between gap-4">
              <span className="text-xs text-zinc-500 dark:text-zinc-400">{row.term}</span>
              <span className="min-w-0 text-right text-xs text-zinc-900 dark:text-zinc-100">
                {row.body}
              </span>
            </div>
          </div>
        ))}
      </dl>
      {next ? (
        <p className="mt-3 border-t border-zinc-200 pt-3 text-xs text-zinc-600 dark:border-zinc-800 dark:text-zinc-300">
          <span className="font-medium text-zinc-900 dark:text-zinc-100">
            What happens next:
          </span>{' '}
          {next}
        </p>
      ) : null}
    </div>
  );
}

/**
 * The cutover, probed live: the new container's state, whether the old
 * version still serves, how long the flip has been in flight, and the
 * verdict — the two moves a person can take when it is stuck, beside it.
 */
export function CutoverPanel({
  projectId,
  deployment,
  onSettled,
}: {
  projectId: string;
  deployment: Deployment;
  onSettled: () => void;
}) {
  const cutover = deployment.cutover;
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();

  if (!cutover) return null;

  const act = (action: () => Promise<{ ok?: boolean; error?: string }>) => {
    setError(null);
    startTransition(async () => {
      const result = await action();
      if (result.error) setError(result.error);
      else {
        router.refresh();
        onSettled();
      }
    });
  };

  const cutoverMinutes = (cutover.waitingMs / 60000).toFixed(1);
  const stuck = cutover.verdict === 'stuck';

  return (
    <section
      className={`rounded-lg border p-6 dark:bg-zinc-900/40 ${
        stuck
          ? 'border-rose-500/40 bg-rose-50 dark:border-rose-800/40 dark:bg-rose-950/20'
          : 'border-zinc-200 bg-white dark:border-zinc-800/80'
      }`}
    >
      <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
        The cutover
      </h2>
      <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
        The flip between the old version and the new one, as it stands
        right now.
      </p>

      <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-2 text-xs sm:grid-cols-4">
        <div>
          <dt className="text-zinc-500 dark:text-zinc-400">New container</dt>
          <dd className="mt-0.5 font-mono tabular-nums">
            {cutover.newContainer.healthy
              ? 'up and answering'
              : cutover.newContainer.running
                ? 'up, not answering yet'
                : 'down'}
          </dd>
        </div>
        <div>
          <dt className="text-zinc-500 dark:text-zinc-400">Old version</dt>
          <dd className="mt-0.5 font-mono tabular-nums">
            {cutover.oldStillServing ? 'still serving' : 'no longer serving'}
          </dd>
        </div>
        <div>
          <dt className="text-zinc-500 dark:text-zinc-400">In cutover</dt>
          <dd className="mt-0.5 font-mono tabular-nums">{cutoverMinutes} min</dd>
        </div>
        <div>
          <dt className="text-zinc-500 dark:text-zinc-400">Verdict</dt>
          <dd
            className={`mt-0.5 font-medium ${
              stuck ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-600 dark:text-emerald-400'
            }`}
          >
            {stuck ? 'stuck' : 'progressing'}
          </dd>
        </div>
      </dl>

      <div className="mt-4 flex flex-wrap gap-2">
        <button
          type="button"
          disabled={pending}
          onClick={() =>
            act(() => finalizeDeploymentAction(projectId, deployment.id))
          }
          className="rounded-md border border-zinc-200 px-3.5 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-800"
        >
          Finalize the cutover
        </button>
        <button
          type="button"
          disabled={pending}
          onClick={() => act(() => cancelDeploymentAction(projectId, deployment.id))}
          className="rounded-md border border-rose-500/40 px-3.5 py-1.5 text-xs font-medium text-rose-600 hover:bg-rose-500/5 disabled:opacity-50 dark:border-rose-500/40 dark:text-rose-400"
        >
          Cancel — keep the old version
        </button>
      </div>
      <p className="mt-2 text-[11px] text-zinc-500 dark:text-zinc-400">
        {stuck
          ? 'The startup budget has passed. Finalize when the container answers; cancel tears it down and the previous version keeps serving.'
          : 'Inside the startup budget: the flip is running its health check.'}
      </p>
      {error ? (
        <p className="mt-2 text-xs text-rose-600 dark:text-rose-400">{error}</p>
      ) : null}
    </section>
  );
}

/**
 * The retry: a failed deployment&rsquo;s source, built again. The new row
 * records the failed one it is the attempt of, and the queue records it
 * as a retry.
 */
export function RetryDeployment({
  projectId,
  deployment,
  onSettled,
}: {
  projectId: string;
  deployment: Deployment;
  onSettled: () => void;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();
  const retried = deployment.status.toUpperCase() === 'FAILED';

  if (!retried) return null;

  const sourceUrl = deployment.sourceUrl ?? deployment.release?.sourceUrl ?? '';

  return (
    <div className="space-y-2">
      <button
        type="button"
        disabled={pending || !sourceUrl}
        onClick={() => {
          setError(null);
          startTransition(async () => {
            const result = await retryDeploymentAction(projectId, deployment.id, {
              gitUrl: sourceUrl,
              branch: deployment.release?.branch ?? 'main',
              retriedFrom: deployment.id,
            });
            if (result.error) setError(result.error);
            else {
              router.refresh();
              onSettled();
            }
          });
        }}
        className="rounded-md border border-zinc-200 px-3.5 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-800"
      >
        Retry this build
      </button>
      {error ? (
        <p className="text-xs text-rose-600 dark:text-rose-400">{error}</p>
      ) : null}
    </div>
  );
}

/**
 * The whole diagnostics surface, polling its own row while it is not
 * terminal: the read is the same one the build section makes, and the
 * cutover's verdict is only true while it is being re-asked.
 */
export function DeploymentDiagnostics({
  projectId,
  deploymentId,
  initial,
  logLines = 0,
}: {
  projectId: string;
  deploymentId: string;
  initial: Deployment;
  /** The build log's line count, when the screen already read it — the
   * statistics read it instead of re-fetching the whole log. */
  logLines?: number;
}) {
  const [deployment, setDeployment] = useState<Deployment>(initial);
  const ref = useRef<Deployment>(initial);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const poll = async () => {
      const current = ref.current;
      const next = await browserApi
        .get<Deployment>(
          `/projects/${projectId}/deployments/${deploymentId}`,
        )
        .catch(() => current);
      if (cancelled) return;
      ref.current = next;
      setDeployment(next);
      if (!TERMINAL.has(next.status.toUpperCase())) {
        timer = setTimeout(poll, 2500);
      }
    };
    void poll();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [projectId, deploymentId]);

  const logLinesProp = logLines;

  return (
    <div className="space-y-6">
      <section className="rounded-lg border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-zinc-900/40">
        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          The timeline
        </h2>
        <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
          The stages it moved through, from the record it kept of itself.
        </p>
        <div className="mt-4">
          <DeploymentTimeline deployment={deployment} />
        </div>
      </section>

      <section className="rounded-lg border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-zinc-900/40">
        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          The numbers
        </h2>
        <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
          What each part took, from the row&rsquo;s own record — a missing
          figure says why, instead of hiding.
        </p>
        <div className="mt-4">
          <DeploymentStats deployment={deployment} logLines={logLinesProp} />
        </div>
      </section>

      <section className="rounded-lg border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-zinc-900/40">
        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          What happened, and why
        </h2>
        <div className="mt-4">
          <DiagnosticsPanel deployment={deployment} />
        </div>
        <div className="mt-4">
          <RetryDeployment
            projectId={projectId}
            deployment={deployment}
            onSettled={() => undefined}
          />
        </div>
      </section>

      {deployment.status.toUpperCase() === 'DEPLOYING' ? (
        <CutoverPanel
          projectId={projectId}
          deployment={deployment}
          onSettled={() => undefined}
        />
      ) : null}
    </div>
  );
}
