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
  if (s === 'BLOCKED') return 'blocked';
  if (s === 'BUILDING' || s === 'IN_PROGRESS' || s === 'RUNNING' || s === 'DEPLOYING')
    return 'building';
  if (s === 'QUEUED' || s === 'PENDING') return 'queued';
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
