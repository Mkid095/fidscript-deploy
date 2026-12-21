import { describe, it, expect } from 'vitest';
import type { DeploymentQueueSnapshot } from '@/lib/api/resources';
import { queueChips, laneLine, schedulerLine } from '@/components/project/deployment-queue-strip';

/**
 * The queue strip's own read, as a person would read it: the counts in
 * the order the queue is read, the lane's occupant + lease, and the
 * scheduler's heartbeat. These are the strip's pure lines — the test
 * checks the wording, not the polling that feeds it.
 */

function snapshot(over: Partial<DeploymentQueueSnapshot> = {}): DeploymentQueueSnapshot {
  return {
    lane: {
      occupant: null,
      occupantStage: null,
      leaseUntil: null,
      driver: null,
      leaseState: 'free',
    },
    scheduler: { lastWatchAt: null, nextWatchAt: null, healthy: true },
    counts: {
      queued: 0,
      building: 0,
      deploying: 0,
      awaitingPromotion: 0,
      succeeded24h: 0,
      failed24h: 0,
      oldestWaitingMs: 0,
    },
    ...over,
  } as DeploymentQueueSnapshot;
}

describe('the queue strip lines', () => {
  it('reads a quiet queue: zero waiting, no occupant, lane free', () => {
    const s = snapshot();
    const chips = queueChips(s);
    expect(chips.find((c) => c.label === 'waiting')?.value).toBe(0);
    expect(laneLine(s)).toBe('Lane free');
  });

  it('counts verifying as the in-flight minus the held candidates', () => {
    const s = snapshot({
      counts: {
        queued: 2,
        building: 1,
        deploying: 3,
        awaitingPromotion: 1,
        succeeded24h: 4,
        failed24h: 1,
        oldestWaitingMs: 120000,
      },
    });
    const chips = queueChips(s);
    expect(chips.find((c) => c.label === 'waiting')?.value).toBe(2);
    expect(chips.find((c) => c.label === 'building')?.value).toBe(1);
    expect(chips.find((c) => c.label === 'verifying')?.value).toBe(2);
    expect(chips.find((c) => c.label === 'awaiting promotion')?.value).toBe(1);
    expect(chips.find((c) => c.label === 'succeeded (24 h)')?.value).toBe(4);
    expect(chips.find((c) => c.label === 'failed (24 h)')?.value).toBe(1);
  });

  it('names the lane occupant, its stage, and a live lease', () => {
    const s = snapshot({
      lane: {
        occupant: { id: '8f3a2b1c-dead', status: 'BUILDING', stage: 'preparing' },
        occupantStage: 'preparing',
        leaseUntil: new Date().toISOString(),
        driver: 'worker',
        leaseState: 'live',
      },
    });
    expect(laneLine(s)).toMatch(/8f3a2b1c/);
    expect(laneLine(s)).toMatch(/Preparing build/);
    expect(laneLine(s)).toMatch(/lease live \(worker\)/);
  });

  it('says a lapsed lease is being taken back', () => {
    const s = snapshot({
      lane: {
        occupant: { id: '11111111-2222', status: 'BUILDING', stage: 'building' },
        occupantStage: 'building',
        leaseUntil: null,
        driver: 'worker',
        leaseState: 'stale',
      },
    });
    expect(laneLine(s)).toMatch(/lease lapsed — the waker takes it back/);
  });

  it('a not-yet-ticked scheduler reads as not yet, not broken', () => {
    const s = snapshot();
    expect(schedulerLine(s)).toBe('Scheduler: not yet ticked since boot');
  });

  it('a healthy scheduler with a tick says so, with its next due', () => {
    const s = snapshot({
      scheduler: {
        lastWatchAt: new Date(Date.now() - 60_000).toISOString(),
        nextWatchAt: new Date(Date.now() + 240_000).toISOString(),
        healthy: true,
      },
    });
    const line = schedulerLine(s);
    expect(line).toMatch(/healthy/);
    expect(line).toMatch(/last tick \d+s ago/);
    expect(line).toMatch(/next in \d+s/);
  });

  it('a failing scheduler says failing, not healthy', () => {
    const s = snapshot({
      scheduler: {
        lastWatchAt: new Date(Date.now() - 1000).toISOString(),
        nextWatchAt: new Date(Date.now() + 300_000).toISOString(),
        healthy: false,
      },
    });
    expect(schedulerLine(s)).toMatch(/failing/);
  });
});
