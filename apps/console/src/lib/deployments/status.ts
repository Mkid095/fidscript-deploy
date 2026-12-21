import type { DeployStatus } from '@/lib/design/types';

/**
 * The platform's deployment status words, into the design's five outcomes.
 *
 * A server-safe helper: no React, no client boundary, so both the server
 * pages (which map a list of deployments before sending it to a client
 * component) and the client components (which label a single row) can
 * use it.
 */
export function toDeployStatus(status: string): DeployStatus {
  const s = status.toUpperCase();
  if (s === 'READY' || s === 'SUCCESS') return 'success';
  // Waiting-for-the-lane is QUEUED; BLOCKED is the legacy spelling the
  // migration backfilled, and the queue's own waker still reads old rows
  // while a rebuild catches up.
  if (s === 'BLOCKED') return 'blocked';
  if (s === 'BUILDING' || s === 'IN_PROGRESS' || s === 'RUNNING' || s === 'DEPLOYING')
    return 'building';
  if (s === 'QUEUED' || s === 'PENDING') return 'queued';
  // The queue's terminal outcomes: an out-dated commit that never built
  // (amber — it was overtaken, not broken), a deployment a person stopped
  // (grey-red, with the reason beside it). They read as the design's
  // blocked and failed, and the label says which one.
  if (s === 'SUPERSEDED') return 'blocked';
  if (s === 'CANCELLED') return 'failed';
  return 'failed';
}

/** The outcome word a status reads as on the screens. */
export const STATUS_LABEL: Record<string, string | undefined> = {
  success: 'Success',
  blocked: 'Blocked',
  building: 'Building',
  queued: 'Queued',
  failed: 'Failed',
};

/**
 * The status word a specific platform status reads as. The five design
 * outcomes are too coarse for the two queue outcomes: 'blocked' and
 * 'failed' both need to say WHICH thing they are — a superseded commit and
 * a genuine blockage are different situations, and so are a cancelled
 * deployment and a broken build.
 */
export function statusLabelFor(status: string): string {
  const s = status.toUpperCase();
  if (s === 'SUPERSEDED') return 'Superseded';
  if (s === 'CANCELLED' || s === 'STOPPED') return 'Cancelled';
  return STATUS_LABEL[toDeployStatus(s)] ?? s;
}

/**
 * The runner's blue-green stage words, into what a person would say: the
 * timeline positions a candidate holds while it is verified next to
 * production, and where its predecessor stands after a flip.
 */
export const STAGE_LABEL: Record<string, string> = {
  waiting: 'Waiting',
  building: 'Building',
  preparing: 'Preparing build',
  deploying: 'Starting container',
  built: 'Build complete',
  candidate: 'Candidate running',
  migrating: 'Database expand',
  verifying: 'Verifying candidate',
  'awaiting-promotion': 'Awaiting promotion',
  promoting: 'Switching traffic',
  draining: 'Draining previous version',
  complete: 'Live',
  monitoring: 'Watching in production',
  verified: 'Verified in production',
  retired: 'Retained for rollback',
  'rolled-back': 'Rolled back',
  retry: 'Retried',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

/** What a specific stage reads as on the screens. */
export function stageLabelFor(stage: string | null | undefined): string | null {
  if (!stage) return null;
  return STAGE_LABEL[stage] ?? stage;
}
