'use client';

import { useEffect, useState } from 'react';

import { browserApi } from '@/lib/api/browser';
import type { DeploymentQueueSnapshot } from '@/lib/api/resources';
import { stageLabelFor } from '@/lib/deployments/status';

/** A count chip: what the queue counts, said in one word and a number. */
export interface QueueChip {
  label: string;
  value: number;
  tone: 'idle' | 'active' | 'good' | 'bad';
}

/**
 * The counts, in the order a person reads the queue: what is waiting and
 * what is moving, then how the last day looked. Zeros stay — a strip that
 * hides its quiet numbers stops telling the truth when it matters.
 */
export function queueChips(snapshot: DeploymentQueueSnapshot): QueueChip[] {
  const c = snapshot.counts;
  const verifying = Math.max(0, c.deploying - c.awaitingPromotion);
  return [
    { label: 'waiting', value: c.queued, tone: c.queued ? 'active' : 'idle' },
    { label: 'building', value: c.building, tone: c.building ? 'active' : 'idle' },
    { label: 'verifying', value: verifying, tone: verifying ? 'active' : 'idle' },
    {
      label: 'awaiting promotion',
      value: c.awaitingPromotion,
      tone: c.awaitingPromotion ? 'active' : 'idle',
    },
    {
      label: 'succeeded (24 h)',
      value: c.succeeded24h,
      tone: c.succeeded24h ? 'good' : 'idle',
    },
    {
      label: 'failed (24 h)',
      value: c.failed24h,
      tone: c.failed24h ? 'bad' : 'idle',
    },
  ];
}

/** The lane, as one line: who holds it, what it is doing, and its lease. */
export function laneLine(snapshot: DeploymentQueueSnapshot): string {
  const { occupant, occupantStage, driver, leaseState } = snapshot.lane;
  if (!occupant) return 'Lane free';
  const who = occupant.id.slice(0, 8);
  const what = occupantStage ? stageLabelFor(occupantStage) : occupant.status;
  const whoLease =
    leaseState === 'live'
      ? `lease live (${driver ?? 'worker'})`
      : leaseState === 'stale'
        ? 'lease lapsed — the waker takes it back'
        : 'settled';
  return `Lane: ${who} · ${what} · ${whoLease}`;
}

/** The scheduler, as one line: its heartbeat and whether it is clean. */
export function schedulerLine(snapshot: DeploymentQueueSnapshot): string {
  const s = snapshot.scheduler;
  if (!s.lastWatchAt && !s.nextWatchAt)
    return 'Scheduler: not yet ticked since boot';
  const now = Date.now();
  const last = s.lastWatchAt ? `${Math.round((now - Date.parse(s.lastWatchAt)) / 1000)}s ago` : 'never';
  const next = s.nextWatchAt
    ? Math.max(0, Math.round((Date.parse(s.nextWatchAt) - now) / 1000))
    : null;
  const nextPart = next != null ? `next in ${next}s` : 'next unknown';
  return `Scheduler: ${s.healthy ? 'healthy' : 'failing'} · last tick ${last} · ${nextPart}`;
}

/**
 * The queue strip: the waiting/building/verifying/promoting counts and the
 * lane + scheduler state, read live from the queue's own snapshot. It
 * polls on a steady beat while the tab is open — the queue moves without
 * the page knowing, and the strip is where that becomes visible.
 */
export function DeploymentQueueStrip({ projectId }: { projectId: string }) {
  const [snapshot, setSnapshot] = useState<DeploymentQueueSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const poll = async () => {
      try {
        const next = await browserApi.get<DeploymentQueueSnapshot>(
          `/projects/${projectId}/deployments/queue`,
        );
        if (cancelled) return;
        if (next) {
          setSnapshot(next);
          setError(null);
        }
      } catch (err) {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'The queue could not be read');
      }
      timer = setTimeout(poll, 5000);
    };
    void poll();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [projectId]);

  const chips = snapshot ? queueChips(snapshot) : null;

  return (
    <section
      className="fq-strip overflow-hidden rounded-lg border border-zinc-200 bg-white dark:border-zinc-800/80 dark:bg-zinc-900/40"
      style={{ containerType: 'inline-size' }}
      aria-label="Deployment queue"
    >
      <style>{`
        .fq-strip { font: inherit; }
        .fq-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 10px 20px; border-bottom: 1px solid var(--rail); }
        .fq-title { font-size: 12px; font-weight: 600; letter-spacing: .01em; color: var(--text); }
        .fq-sub { font-size: 11px; color: var(--text-dim); font-variant-numeric: tabular-nums; }
        .fq-chips { display: flex; flex-wrap: wrap; gap: 8px; padding: 12px 20px; }
        .fq-chip { display: inline-flex; align-items: baseline; gap: 6px; padding: 4px 10px; border: 1px solid var(--rail); border-radius: var(--radius-full); font-size: 11px; color: var(--text-muted); background: var(--well); min-width: 0; }
        .fq-chip b { font-weight: 600; font-variant-numeric: tabular-nums; color: var(--text); }
        .fq-chip[data-tone='active'] b { color: var(--accent); }
        .fq-chip[data-tone='good'] b { color: var(--success); }
        .fq-chip[data-tone='bad'] b { color: var(--danger); }
        .fq-state { display: flex; flex-wrap: wrap; gap: 4px 16px; padding: 0 20px 12px; }
        .fq-line { font-size: 11px; font-variant-numeric: tabular-nums; color: var(--text-dim); min-width: 0; }
        .fq-line[data-warn] { color: var(--danger); }
        .fq-err { padding: 0 20px 12px; font-size: 11px; color: var(--danger); }
        @container (max-width: 480px) { .fq-head { flex-direction: column; align-items: flex-start; gap: 4px; } }
      `}</style>

      <div className="fq-head">
        <span className="fq-title">Queue</span>
        <span className="fq-sub">
          {snapshot ? 'live' : 'reading…'}
        </span>
      </div>

      {chips ? (
        <div className="fq-chips">
          {chips.map((chip) => (
            <span key={chip.label} className="fq-chip" data-tone={chip.tone}>
              <b>{chip.value}</b>
              {chip.label}
            </span>
          ))}
        </div>
      ) : null}

      {snapshot ? (
        <div className="fq-state">
          <span className="fq-line">{laneLine(snapshot)}</span>
          <span
            className="fq-line"
            data-warn={snapshot.lane.leaseState === 'stale' ? true : undefined}
          >
            {schedulerLine(snapshot)}
          </span>
        </div>
      ) : null}

      {error ? (
        <div className="fq-err">
          {error} — the strip is showing the last successful read.
        </div>
      ) : null}
    </section>
  );
}
