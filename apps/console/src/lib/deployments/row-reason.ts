import type { Deployment } from '@/lib/api/resources';

/**
 * The history table's reason gate, as a server-safe module: the statuses
 * whose recorded reason is still the truth about the row, what a QUEUED
 * row is doing (its live blocker, or the free lane), and the resulting
 * line. It lives here — next to the status words — so a component and a
 * test can both read it without dragging a client's action graph into the
 * module.
 */

/** The statuses whose recorded reason is still the truth about the row.
 * A success row may still carry an old "waiting for …" line the queue
 * wrote when it was queued — that text is no longer true, so it is
 * withheld. Only settled non-success rows keep their reason. */
export const REASON_IS_TRUE_FOR = new Set([
  'failed',
  'cancelled',
  'superseded',
  'rolled_back',
  'stopped',
]);

/** What a QUEUED row is doing, said the way the queue says it: its place
 * in the lane, what it is live-blocked on, or — when the lane is free but
 * the queue left a reason on the row — that reason. The blocker is read
 * live from the lane (`waitingFor`), so a settled lane never shows a
 * phantom "waiting for deployment …". A free lane with a recorded reason is
 * the guard's own hold: the build was attempted on a tick and the host
 * declined it (its text says so and that the tick retries it) — that is
 * the truth of the row, and it beats the generic "lane is free" line. */
export function queueLine(deployment: Deployment): string | null {
  if (deployment.status !== 'queued') return null;
  const position = deployment.queuePosition ?? 1;
  const where = position === 1 ? 'First in queue' : `${position} in queue`;
  const blocker = deployment.waitingFor;
  if (blocker)
    return `${where} — waiting for ${blocker.deploymentId.slice(0, 8)} (${blocker.status})`;
  if (deployment.failureReason) return `${where} — ${deployment.failureReason}`;
  return `${where} — the lane is free, the next queue tick starts this`;
}

/** The row's own record of why it is where it is: the queue writes it, so
 * a status with a reason beside it never needs a guess — EXCEPT that a
 * settled success does not keep a stale waiting line, and a queued row
 * shows its live blocker instead of a frozen one. */
export function rowReason(deployment: Deployment): string | null {
  const queued = queueLine(deployment);
  if (queued) return queued;
  if (REASON_IS_TRUE_FOR.has(deployment.status) && deployment.failureReason)
    return deployment.failureReason;
  return null;
}
