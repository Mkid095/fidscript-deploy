'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Check, Copy, ExternalLink, X } from 'lucide-react';

import { browserApi } from '@/lib/api/browser';
import { BuildLogViewer } from '@/components/project/build-log-viewer';
import { StatusLabel } from '@/components/design/ui';

interface Deployment {
  id: string;
  status: string;
  deploymentUrl: string | null;
  error?: string | null;
  release?: { version: string | null; branch: string | null; sourceUrl?: string | null } | null;
}

/** The phases a deployment walks, in the order the build log shows them. */
const PHASES = ['Queued', 'Building', 'Deploying', 'Ready'] as const;

/** A status as the phase row reads it. */
function phaseOf(status: string): { index: number; failed: boolean } {
  switch (status) {
    case 'PENDING':
    case 'QUEUED':
      return { index: 0, failed: false };
    case 'BUILDING':
      return { index: 1, failed: false };
    case 'DEPLOYING':
      return { index: 2, failed: false };
    case 'SUCCESS':
    case 'READY':
      return { index: 3, failed: false };
    default:
      // FAILED, STOPPED, CANCELED — the phase it stopped in says which.
      return { index: 1, failed: true };
  }
}

/** A rough width for the bar, from the phase alone. */
function progressOf(status: string): number {
  switch (status) {
    case 'PENDING':
    case 'QUEUED':
      return 8;
    case 'BUILDING':
      return 45;
    case 'DEPLOYING':
      return 82;
    case 'SUCCESS':
    case 'READY':
      return 100;
    default:
      return 45;
  }
}

/** A build that lands is worth a moment of colour. No dependency: a handful
    of particles fall, and the container takes itself away when they do. */
function confetti() {
  if (typeof document === 'undefined') return;
  const colors = ['#ff6a1a', '#ff8d4d', '#34d399', '#60a5fa'];
  const container = document.createElement('div');
  container.style.cssText =
    'position:fixed;inset:0;pointer-events:none;z-index:60;overflow:hidden';
  document.body.appendChild(container);
  for (let i = 0; i < 48; i += 1) {
    const piece = document.createElement('span');
    const size = 6 + Math.random() * 6;
    piece.style.cssText = [
      'position:absolute',
      `left:${Math.random() * 100}%`,
      'top:-16px',
      `width:${size}px`,
      `height:${size * 0.6}px`,
      `background:${colors[i % colors.length]}`,
      'border-radius:1px',
      'opacity:0.95',
    ].join(';');
    container.appendChild(piece);
    const fall = 900 + Math.random() * 700;
    piece.animate(
      [
        { transform: 'translateY(0) rotate(0deg)', opacity: 0.95 },
        {
          transform: `translateY(100vh) rotate(${
            Math.random() > 0.5 ? 360 : -360
          }deg)`,
          opacity: 0,
        },
      ],
      { duration: fall, easing: 'cubic-bezier(0.4, 0, 1, 0)' },
    ).onfinish = () => piece.remove();
  }
  window.setTimeout(() => container.remove(), 2200);
}

/**
 * The build, while it happens.
 *
 * The deployment is asked for every few seconds, and the build log is read
 * from the same place — so what is shown is what the platform saw. The
 * phases walk the bar as the status moves, and a build that failed says so
 * with the way back: deploy the same settings again.
 */
export function DeploymentProgressStep({
  projectId,
  projectSlug,
  deploymentId,
  deployLabel,
  frameworkLabel,
  onRetry,
  remainingApps = [],
  onDeployAnother,
}: {
  projectId: string;
  projectSlug: string;
  deploymentId: string;
  /** What this deployment is doing to the project's live application, if anything. */
  deployLabel?: string;
  /** What was detected, for the facts line — when the plan is on hand. */
  frameworkLabel?: string;
  /** Start the same deployment again — the settings are already said. */
  onRetry?: () => void;
  /** The monorepo's other applications, when the repository holds several. */
  remainingApps?: Array<{ path: string; name: string; frameworkLabel: string }>;
  onDeployAnother?: (path: string) => void;
}) {
  const [deployment, setDeployment] = useState<Deployment | null>(null);
  const [logs, setLogs] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [copied, setCopied] = useState(false);

  // The clock runs while the deployment is on the move, and stops when it
  // is not — the seconds a build took are one of the facts worth reading.
  useEffect(() => {
    setElapsed(0);
    const startedAt = Date.now();
    const clock = setInterval(
      () => setElapsed(Math.floor((Date.now() - startedAt) / 1000)),
      1000,
    );
    return () => clearInterval(clock);
  }, [deploymentId]);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const poll = async () => {
      try {
        const result = await browserApi.get<Deployment>(
          `/projects/${projectId}/deployments/${deploymentId}`,
        );
        if (cancelled) return;
        setDeployment(result);
        setError(null);

        // The log grows while the build runs, so it is read again and again
        // and what is new is added. The platform has no stream for it — the
        // build log is read where it is kept.
        const log = await browserApi
          .get<{ logs: string }>(
            `/projects/${projectId}/deployments/${deploymentId}/logs`,
          )
          .catch(() => ({ logs: '' }));
        if (!cancelled)
          setLogs((current) =>
            (log.logs ?? '').length > current.length ? log.logs : current,
          );

        const finishedStatus = (result.status ?? '').toUpperCase();
        if (
          finishedStatus === 'SUCCESS' ||
          finishedStatus === 'READY' ||
          finishedStatus === 'FAILED' ||
          finishedStatus === 'STOPPED'
        ) {
          return;
        }

        timer = setTimeout(poll, 2000);
      } catch (err) {
        if (cancelled) return;
        setError(
          err instanceof Error
            ? err.message
            : 'The deployment could not be read.',
        );
        timer = setTimeout(poll, 5000);
      }
    };

    poll();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [projectId, deploymentId]);

  const status = (deployment?.status ?? 'PENDING').toUpperCase();
  const finished =
    status === 'SUCCESS' ||
    status === 'READY' ||
    status === 'FAILED' ||
    status === 'STOPPED';
  const { index: phase, failed } = phaseOf(status);
  const failedMessage =
    deployment?.error ?? (failed ? 'The build did not finish.' : null);
  const stageWord = PHASES[phase];

  // The confetti fires the first time the build lands, and only that time.
  const firedRef = useRef(false);
  useEffect(() => {
    if (status === 'SUCCESS' && !firedRef.current) {
      firedRef.current = true;
      confetti();
    }
  }, [status]);

  const copyUrl = async () => {
    if (!deployment?.deploymentUrl) return;
    try {
      await navigator.clipboard.writeText(deployment.deploymentUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* the clipboard is not available — nothing to do */
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <div className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          {deployLabel ? `Deploying — ${deployLabel}` : 'The deployment'}
        </div>
        <div className="font-mono text-xs tabular-nums text-orange-600 dark:text-orange-400">
          {stageWord}
          {!finished ? ` · ${elapsed}s` : ''}
        </div>
      </div>

      {/* The bar, and the phases it walks */}
      <div>
        <div
          className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-800"
          role="progressbar"
          aria-valuenow={progressOf(status)}
          aria-valuemax={100}
        >
          <div
            className={`h-full rounded-full transition-all duration-500 ${
              failed
                ? 'bg-rose-500'
                : status === 'SUCCESS' || status === 'READY'
                  ? 'bg-emerald-500'
                  : 'bg-orange-500'
            }`}
            style={{ width: `${progressOf(status)}%` }}
          />
        </div>

        <div className="mt-3 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
          {PHASES.map((name, position) => {
            const done = !failed && position < phase;
            const active = !failed && position === phase;
            const isFailedHere = failed && position === phase;
            return (
              <div
                key={name}
                className={`rounded-md border px-3 py-2 text-center font-medium ${
                  isFailedHere
                    ? 'border-rose-500/40 bg-rose-500/10 text-rose-600 dark:text-rose-400'
                    : done
                      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                      : active
                        ? 'border-orange-500/40 bg-orange-500/10 text-orange-600 dark:text-orange-400'
                        : 'border-zinc-200 text-zinc-400 dark:border-zinc-800'
                }`}
              >
                <span className="inline-flex items-center gap-1.5">
                  {isFailedHere ? (
                    <X className="h-3.5 w-3.5" aria-hidden />
                  ) : done ? (
                    <Check className="h-3.5 w-3.5" aria-hidden />
                  ) : active ? (
                    <span
                      className="inline-block size-3 animate-spin rounded-full border-2 border-orange-500 border-t-transparent"
                      aria-hidden
                    />
                  ) : null}
                  {name}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {error ? <p className="text-xs text-rose-600 dark:text-rose-400">{error}</p> : null}

      {failed && failedMessage ? (
        <div className="rounded-md border border-rose-500/40 bg-rose-500/5 px-4 py-3">
          <p className="text-sm font-medium text-rose-600 dark:text-rose-400">
            The deployment did not finish.
          </p>
          <p className="mt-1 text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
            {failedMessage} The error is in the last lines of the log below —
            fix it in the repository, change the build settings, or start the
            same deployment again.
          </p>
        </div>
      ) : null}

      <BuildLogViewer logs={logs} status={status} />

      {(status === 'SUCCESS' || status === 'READY') &&
      deployment?.deploymentUrl ? (
        <div className="space-y-4 rounded-lg border border-emerald-500/30 bg-white p-5 dark:bg-zinc-900/40 dark:border-emerald-500/30">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                Your deployment is live
              </h3>
              <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                Built in {elapsed}s
                {frameworkLabel ? ` · ${frameworkLabel}` : ''}
                {deployment.release?.branch ? ` · ${deployment.release.branch}` : ''}
              </p>
              {deployment.release?.sourceUrl?.includes('github.com') ? (
                <p className="mt-2 text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
                  The source is a GitHub repository, so the push webhook is
                  registered and auto-deploy is on by default: committing and
                  pushing to the branch deploys by itself, no manual deploy.
                  The switch lives under Deployments → Settings.
                </p>
              ) : null}
            </div>
            <StatusLabel status="success" />
          </div>

          <div className="flex items-center justify-between gap-2">
            <a
              href={deployment.deploymentUrl}
              target="_blank"
              rel="noreferrer"
              className="truncate font-mono text-sm font-medium text-emerald-600 hover:underline dark:text-emerald-400"
            >
              {deployment.deploymentUrl}
            </a>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={copyUrl}
                className="inline-flex items-center gap-1.5 rounded-md border border-zinc-200 bg-white px-3.5 py-1.5 text-xs font-medium text-zinc-900 hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:bg-zinc-800"
              >
                {copied ? (
                  <Check className="h-3 w-3 text-emerald-500" />
                ) : (
                  <Copy className="h-3 w-3 text-zinc-400" />
                )}
                <span>{copied ? 'Copied' : 'Copy'}</span>
              </button>
              <a
                href={deployment.deploymentUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 rounded-md bg-orange-500 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-orange-600"
              >
                <ExternalLink className="h-3 w-3" />
                <span>Visit</span>
              </a>
            </div>
          </div>

          {remainingApps.length > 0 ? (
            <div className="rounded-md border border-zinc-200 p-3 dark:border-zinc-800">
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                The repository also holds{' '}
                {remainingApps.map((app, index) => (
                  <span key={app.path}>
                    {index > 0 ? ', ' : ''}
                    <span className="font-medium text-zinc-900 dark:text-zinc-100">
                      {app.name}
                    </span>
                    <span className="text-zinc-500 dark:text-zinc-400">
                      {' '}
                      ({app.frameworkLabel})
                    </span>
                  </span>
                ))}
                . This project deploys one application at a time — the next
                one is configured the same way.
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                {remainingApps.map((app) => (
                  <button
                    key={app.path}
                    type="button"
                    onClick={() => onDeployAnother?.(app.path)}
                    className="rounded-md border border-zinc-200 px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-800"
                  >
                    Deploy {app.name} next
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          <div className="flex flex-wrap justify-end gap-2">
            <Link
              href={`/projects/${projectSlug}/domains`}
              className="rounded-md border border-zinc-200 px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              Add a domain
            </Link>
            <Link
              href={`/projects/${projectSlug}/deployments`}
              className="rounded-md border border-zinc-200 px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              View deployment history
            </Link>
          </div>
        </div>
      ) : null}

      {failed && onRetry ? (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={onRetry}
            className="rounded-md bg-orange-500 px-4 py-2 text-xs font-medium text-white hover:bg-orange-600"
          >
            Deploy again
          </button>
        </div>
      ) : null}
    </div>
  );
}
