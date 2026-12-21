import { describe, it, expect } from 'vitest';
import type { Deployment } from '@/lib/api/resources';
import { rowReason, queueLine, REASON_IS_TRUE_FOR } from '@/lib/deployments/row-reason';

/**
 * The history table's reason line, the way the status gate reads it: a
 * settled success never keeps a stale "waiting for …" line, a queued row
 * shows its LIVE blocker (or the free lane), and only settled failures
 * keep their recorded reason. This is the exact symptom the dashboard kept
 * reporting — a SUCCESS row still saying it was waiting.
 */

function row(over: Partial<Deployment>): Deployment {
  return {
    id: 'dep-1',
    projectId: 'p-1',
    releaseId: null,
    status: 'success',
    deploymentUrl: null,
    createdAt: '2026-12-01T00:00:00Z',
    completedAt: '2026-12-01T00:01:00Z',
    ...over,
  } as Deployment;
}

describe('the history table reason gate', () => {
  it('withholds a stale waiting line from a settled SUCCESS row', () => {
    // The queue wrote "waiting for X" into failureReason when it was
    // queued; the success cleared it server-side, but even a row that
    // still carries the text must not show it.
    const d = row({
      status: 'success',
      failureReason: 'Waiting for deployment 8f3a2b1c to finish',
    });
    expect(rowReason(d)).toBeNull();
  });

  it('shows the live blocker for a QUEUED row', () => {
    const d = row({
      status: 'queued',
      queuePosition: 2,
      waitingFor: {
        deploymentId: '8f3a2b1c',
        status: 'building',
        stage: 'preparing',
        startedAt: '2026-12-01T00:00:00Z',
      },
    });
    expect(queueLine(d)).toMatch(/waiting for 8f3a2b1c \(building\)/);
  });

  it('says the lane is free when a QUEUED row has no live blocker', () => {
    const d = row({
      status: 'queued',
      queuePosition: 1,
      waitingFor: null,
    });
    expect(queueLine(d)).toMatch(/lane is free/);
  });

  it('shows the guard\'s own hold reason when a free-lane QUEUED row carries one', () => {
    // The resource guard held the build on every tick (its text says the
    // tick retries it) and recorded that hold on the row — the row's own
    // words beat the generic "lane is free" line, which would hide why
    // the tick keeps declining the build.
    const d = row({
      status: 'queued',
      queuePosition: 1,
      waitingFor: null,
      failureReason:
        "Host resource pressure: host headroom 2376MB (free 2260 + swap 116) is below the 2048MB needed + 512MB margin; host load 4.40 is above the 3.00 ceiling — held, the queue's own tick retries",
    });
    expect(queueLine(d)).toMatch(/Host resource pressure/);
    expect(queueLine(d)).not.toMatch(/lane is free/);
    expect(rowReason(d)).toBe(queueLine(d));
  });

  it('lets a FAILED row keep its recorded reason', () => {
    const d = row({ status: 'failed', failureReason: 'the build broke' });
    expect(rowReason(d)).toBe('the build broke');
  });

  it('lets a CANCELLED row keep its reason', () => {
    const d = row({ status: 'cancelled', failureReason: 'Cancelled by the operator' });
    expect(rowReason(d)).toBe('Cancelled by the operator');
  });

  it('the terminal-reason set is exactly the settled non-success states', () => {
    for (const s of ['failed', 'cancelled', 'superseded', 'rolled_back', 'stopped']) {
      expect(REASON_IS_TRUE_FOR.has(s)).toBe(true);
    }
    for (const s of ['success', 'queued', 'building', 'deploying']) {
      expect(REASON_IS_TRUE_FOR.has(s)).toBe(false);
    }
  });
});
