'use client';

import { useEffect, useRef, useState } from 'react';

import { browserApi } from '@/lib/api/browser';
import type { Deployment } from '@/lib/api/resources';
import {
  cancelDeploymentAction,
  promoteDeploymentAction,
  retryInPlaceAction,
} from '@/app/(project)/projects/[projectId]/deployments/actions';
import {
  DeploymentDetailsPanel,
  type DeploymentStatus,
  type PanelDeployment,
  type DeploymentStep,
  type DeploymentCheck,
} from '@/components/deployment/deployment-details-panel';

// The status words and their outcome labels live in a server-safe module;
// re-exported here so the screens that already import them from the
// slide-over keep working.
export { toDeployStatus, STATUS_LABEL } from '@/lib/deployments/status';
export { statusLabelFor } from '@/lib/deployments/status';

/** The platform's status word, into the panel's five outcomes. */
function toPanelStatus(status: string): DeploymentStatus {
  const upper = status.toUpperCase();
  if (upper === 'SUCCESS' || upper === 'READY') return 'ready';
  if (upper === 'FAILED') return 'failed';
  if (upper === 'CANCELLED' || upper === 'STOPPED') return 'canceled';
  if (upper === 'DEPLOYING' || upper === 'BUILDING') return 'building';
  return 'queued';
}

/**
 * The build's steps, read off the row's own `stageLog` — the queue wrote a
 * stage on every transition, so a finished row shows the whole path and an
 * in-flight one shows where it is. A stage that was never reached stays
 * pending, not a guess.
 */
function stepsFrom(
  stageLog: Array<{ stage: string; at: string }> | null | undefined,
  status: string,
): DeploymentStep[] {
  const log = stageLog ?? [];
  const at = (s: string) => log.find((e) => e.stage === s)?.at;
  const dur = (from?: string, to?: string) =>
    from && to ? new Date(to).getTime() - new Date(from).getTime() : undefined;
  const created = at('building') ? at('building')! : undefined;

  const reached = (s: string) => log.some((e) => e.stage === s);
  const terminal = status.toUpperCase();

  const buildDone = terminal === 'SUCCESS' || terminal === 'READY';
  const cutoverDone = reached('complete') || terminal === 'SUCCESS';
  const failedAt = log[log.length - 1]?.stage;

  return [
    {
      id: 'queue',
      label: 'Queued',
      status:
        buildDone || cutoverDone || terminal === 'FAILED' || terminal === 'CANCELLED'
          ? 'success'
          : 'running',
      durationMs: dur(created, at('building') ? undefined : at('deploying')),
    },
    {
      id: 'build',
      label: 'Build',
      status:
        terminal === 'SUCCESS' || terminal === 'READY'
          ? 'success'
          : failedAt === 'failed' && !reached('deploying')
            ? 'failed'
            : reached('deploying') || cutoverDone
              ? 'success'
              : terminal === 'FAILED' || terminal === 'CANCELLED'
                ? 'failed'
                : 'running',
      durationMs: dur(at('building'), at('deploying') ?? (cutoverDone ? at('complete') : undefined)),
    },
    {
      id: 'cutover',
      label: reached('candidate') ? 'Promote' : 'Cutover',
      status: cutoverDone
        ? 'success'
        : terminal === 'DEPLOYING'
          ? 'running'
          : terminal === 'FAILED' && reached('deploying')
            ? 'failed'
            : terminal === 'CANCELLED'
              ? 'skipped'
              : 'pending',
      durationMs: dur(at('deploying'), at('complete') ?? at('failed') ?? at('cancelled')),
    },
  ];
}

/** A console deployment + its build log blob, into the panel's own shape. */
function toPanel(
  d: Deployment,
  logs: string,
  projectName: string,
): PanelDeployment {
  const lines = logs ? logs.split('\n') : [];
  const status = toPanelStatus(d.status);
  const reason = d.failureReason ?? null;
  const isFailed = status === 'failed';

  // What the build checked, in the panel's check list: the env gate's
  // verdict, and — the one §7 asked for — the image's durability, said
  // plainly: pushed (durable in the registry), skipped (no registry on
  // this platform, local-only by design), failed (a registry is reachable
  // but the image did not reach it).
  const checks: DeploymentCheck[] = [
    ...(d.envValidation
      ? [
          {
            label: 'Environment variables',
            status: (d.envValidation.ok ? 'passed' : 'failed') as DeploymentCheck['status'],
            detail: `${d.envValidation.errors?.length ?? 0} errors`,
          },
        ]
      : []),
    ...(d.registryPushStatus
      ? [
          {
            label: 'Registry push',
            status:
              d.registryPushStatus === 'pushed'
                ? ('passed' as const)
                : d.registryPushStatus === 'skipped'
                  ? ('warning' as const)
                  : ('failed' as const),
            detail:
              d.registryPushStatus === 'pushed'
                ? d.registryPushTag ?? 'durable'
                : d.registryPushReason ?? undefined,
          },
        ]
      : []),
  ];

  return {
    id: d.id,
    project: projectName,
    commitSha: d.commitSha ?? d.release?.commitSha ?? d.id,
    commitMessage: d.commitMessage ?? d.release?.commitMessage ?? undefined,
    branch: d.release?.branch ?? undefined,
    environment: 'Production',
    status,
    triggerSource: d.triggerSource ?? undefined,
    supersededBy: d.supersededBy ?? undefined,
    retriedFrom: d.retriedFrom ?? undefined,
    createdAt: d.createdAt,
    durationMs: d.buildDurationMs ?? undefined,
    url: d.deploymentUrl ?? undefined,
    domains: undefined,
    repo: d.sourceUrl ?? undefined,
    errorMessage: isFailed ? reason ?? undefined : undefined,
    failedCommand:
      isFailed && reason && reason.startsWith('Command failed') ? reason : undefined,
    steps: stepsFrom(d.stageLog, d.status),
    stage: d.stage ?? null,
    checks: checks.length ? checks : undefined,
    logs: lines,
    queuePosition: d.queuePosition ?? undefined,
    cutover: d.cutover ?? undefined,
    registryPushStatus: d.registryPushStatus ?? null,
    registryPushTag: d.registryPushTag ?? null,
    registryPushReason: d.registryPushReason ?? null,
    failureClass: d.failureClass ?? null,
    attempt: d.attempt ?? undefined,
    maxAttempts: d.maxAttempts ?? undefined,
    cancelRequestedAt: d.cancelRequestedAt ?? null,
    waitingFor: d.waitingFor ?? null,
  };
}

/**
 * The deployment inspector, as the platform's own detail sheet: one side
 * panel that opens from the history table. It is the real record — the
 * row's own status, the reason it is where it is, the queue position, the
 * live cutover probe — not a photograph, because while the row is not
 * terminal the read is re-asked every 2.5 s, the way the detail page
 * polls. The panel fits its own width (container query), its sections are
 * collapsible, and every icon button reveals its purpose on hover.
 */
export function DeploymentSlideOver({
  deployment,
  projectName,
  projectSlug,
  onClose,
  onPromoted,
}: {
  deployment: Deployment;
  projectName: string;
  projectSlug?: string;
  onClose: () => void;
  /** Called after the owner's promote succeeds: the row is no longer holding. */
  onPromoted?: () => void;
}) {
  const [live, setLive] = useState<Deployment>(deployment);
  const liveRef = useRef<Deployment>(deployment);
  const [logs, setLogs] = useState<string>('');
  const logsRef = useRef<string>('');

  useEffect(() => {
    liveRef.current = deployment;
    setLive(deployment);
  }, [deployment]);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const poll = async () => {
      const row = liveRef.current;
      const [nextRow, log] = await Promise.all([
        browserApi
          .get<Deployment>(`/projects/${row.projectId}/deployments/${row.id}`)
          .then((r) => r ?? row)
          .catch(() => row),
        browserApi
          .get<{ logs: string }>(
            `/projects/${row.projectId}/deployments/${row.id}/logs`,
          )
          .then((result) => result?.logs ?? '')
          .catch(() => logsRef.current),
      ]);
      if (cancelled) return;
      liveRef.current = nextRow;
      logsRef.current = log;
      setLive(nextRow);
      setLogs(log);
      // The queue moves without the list knowing, and the log is speaking
      // all the time a build runs — keep reading on a steady beat.
      timer = setTimeout(poll, 2500);
    };
    void poll();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [deployment.id, deployment.projectId]);

  void projectSlug;

  const panel = toPanel(live, logs, projectName);

  // The owner's own button: a verified candidate that is holding at
  // awaiting-promotion gets flipped from right here. The panel's 2.5 s
  // poll shows the flip land; the caller (if any) hears about it too.
  const [promoting, setPromoting] = useState(false);
  const promote = () => {
    if (promoting) return;
    setPromoting(true);
    void promoteDeploymentAction(live.projectId, live.id).then((r) => {
      setPromoting(false);
      if (!r.error) onPromoted?.();
    });
  };

  // Cancelling and retrying re-ask the platform and let the poll show the
  // result: a queued row cancelled, a build cancelled at its boundary, a
  // failed row back in the queue as attempt N+1.
  const [acting, setActing] = useState(false);
  const cancel = () => {
    if (acting) return;
    setActing(true);
    void cancelDeploymentAction(live.projectId, live.id).then(() => setActing(false));
  };
  const retry = () => {
    if (acting) return;
    setActing(true);
    void retryInPlaceAction(live.projectId, live.id).then(() => setActing(false));
  };

  return (
    <DeploymentDetailsPanel
      deployment={panel}
      open
      onClose={onClose}
      onPromote={promoting ? undefined : promote}
      onCancel={acting ? undefined : cancel}
      onRetry={acting ? undefined : retry}
    />
  );
}
