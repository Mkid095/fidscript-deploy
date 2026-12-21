'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  type EmailIpReputationSample,
  type EmailReputationReport,
} from '@/lib/api/email';
import {
  toggleEmergencyStopAction,
  toggleSendingPausedAction,
  startWarmupAction,
} from '@/app/(project)/projects/[projectId]/email/actions';
import { CARD, SUB, DIVIDE, MONO, WARN_BOX, EMPTY } from './email-design';

const PROXY = '/console/api/v1';

/** Client-side reads of the reputation surface, through the auth proxy. */
async function fetchReport(projectId: string): Promise<EmailReputationReport | null> {
  try {
    const res = await fetch(`${PROXY}/projects/${projectId}/email/reputation`, {
      cache: 'no-store',
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function fetchIpSamples(projectId: string): Promise<EmailIpReputationSample[]> {
  try {
    const res = await fetch(
      `${PROXY}/projects/${projectId}/email/ip-reputation?limit=12`,
      { cache: 'no-store' },
    );
    if (!res.ok) return [];
    return await res.json();
  } catch {
    return [];
  }
}

function tierLabel(tier: string): { text: string; cls: string } {
  switch (tier) {
    case 'trusted':
      return { text: 'Trusted', cls: 'text-emerald-600 dark:text-emerald-400' };
    case 'moderate':
      return { text: 'Moderate', cls: 'text-zinc-600 dark:text-zinc-300' };
    case 'restricted':
      return { text: 'Restricted', cls: 'text-amber-600 dark:text-amber-400' };
    case 'quarantined':
      return { text: 'Quarantined', cls: 'text-orange-600 dark:text-orange-400' };
    case 'blocked':
      return { text: 'Blocked', cls: 'text-rose-600 dark:text-rose-400' };
    default:
      return { text: tier, cls: 'text-zinc-500 dark:text-zinc-400' };
  }
}

function blocklistVerdict(sample: EmailIpReputationSample): { text: string; cls: string } {
  if (sample.listed) return { text: 'Listed', cls: 'text-rose-600 dark:text-rose-400' };
  const r = sample.response ?? '';
  if (r.startsWith('lookup_error')) return { text: 'Unknown', cls: 'text-zinc-500 dark:text-zinc-400' };
  // NXDOMAIN / reserved-block-clean / no-listing-info all mean "not listed".
  return { text: 'Clean', cls: 'text-emerald-600 dark:text-emerald-400' };
}

/**
 * The deliverability panel: what the shared outbound IP is doing on the
 * blocklists, how every domain's reputation tier stands, the recent abuse
 * trail, and the reversible kill switches — all read live, all real.
 *
 * The IP samples are platform-wide (one shared sending IP backs every
 * domain), so they are polled on the client through the auth proxy; the
 * domain reputation is the same poll's sibling fetch. A domain the user
 * cannot see stays out of the table.
 */
export function EmailDeliverabilityCard({ projectId }: { projectId: string }) {
  const [report, setReport] = useState<EmailReputationReport | null>(null);
  const [ipSamples, setIpSamples] = useState<EmailIpReputationSample[]>([]);
  const [pending, setPending] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [r, ip] = await Promise.all([
      fetchReport(projectId),
      fetchIpSamples(projectId),
    ]);
    setReport(r);
    setIpSamples(ip);
  }, [projectId]);

  useEffect(() => {
    load();
    const interval = setInterval(load, 30_000);
    return () => clearInterval(interval);
  }, [load]);

  const act = async (fn: () => Promise<{ ok?: boolean; error?: string }>) => {
    setPending(true);
    setNote(null);
    const res = await fn();
    if (res.error) setNote(res.error);
    await load();
    setPending(false);
  };

  // One IP's latest sample per blocklist (the trend is behind the panel, the
  // verdict is what matters here).
  const latestByList = new Map<string, EmailIpReputationSample>();
  for (const s of [...ipSamples].sort((a, b) => a.checkedAt.localeCompare(b.checkedAt))) {
    latestByList.set(s.blocklist, s);
  }

  return (
    <div className="space-y-6">
      {/* Outbound IP reputation — the shared sending address. */}
      <div className={CARD}>
        <div className="flex items-center justify-between px-6 pt-6 pb-2">
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            Outbound IP
          </h2>
          <span className={`text-xs ${SUB}`}>checked {ipSamples[0] ? new Date(ipSamples[0].checkedAt).toLocaleTimeString() : '—'}</span>
        </div>
        <p className={`px-6 mb-3 ${SUB}`}>
          Every hosted domain sends from this one address; a blocklist hit here
          lands in spam for all of them at once.
        </p>
        {latestByList.size === 0 ? (
          <div className={EMPTY}>No blocklist samples yet — the first sweep lands within an hour.</div>
        ) : (
          <div className={DIVIDE}>
            {[...latestByList.values()].map((s) => {
              const v = blocklistVerdict(s);
              return (
                <div key={s.blocklist} className="flex items-center justify-between px-6 py-2.5">
                  <span className={`text-xs ${MONO}`}>{s.blocklist}</span>
                  <span className={`text-xs font-medium ${v.cls}`}>{v.text}</span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Per-domain reputation + kill switches. */}
      <div className={CARD}>
        <div className="flex items-center justify-between px-6 pt-6 pb-2">
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            Domain reputation
          </h2>
          <span className={`text-xs ${SUB}`}>
            {report ? `${report.domains.length} domain${report.domains.length === 1 ? '' : 's'}` : '…'}
          </span>
        </div>
        <p className={`px-6 mb-3 ${SUB}`}>
          Score and tier are computed over the last 30 days of deliveries; a
          suspended domain stops sending until it is unpaused.
        </p>
        {!report ? (
          <div className={EMPTY}>Loading reputation…</div>
        ) : report.domains.length === 0 ? (
          <div className={EMPTY}>No email domains yet.</div>
        ) : (
          <div className={DIVIDE}>
            {report.domains.map((d) => {
              const rep = d.reputation;
              const tier = rep ? tierLabel(rep.tier) : { text: 'No data', cls: 'text-zinc-500 dark:text-zinc-400' };
              return (
                <div key={d.id} className="flex flex-wrap items-center justify-between gap-2 px-6 py-3">
                  <div className="min-w-0">
                    <div className="truncate text-xs font-medium text-zinc-900 dark:text-zinc-100">
                      {d.domain}
                    </div>
                    <div className={`mt-0.5 ${SUB}`}>
                      {rep ? (
                        <>
                          <span className="tabular-nums">{Math.round(rep.reputationScore)}</span>
                          {' · '}{tier.text}
                          {rep.emergencyStop ? ' · kill switch' : ''}
                          {rep.sendingPaused ? ' · paused' : ''}
                        </>
                      ) : (
                        'No delivery history yet'
                      )}
                    </div>
                    {d.warmup ? (
                      <div className={`mt-0.5 ${SUB}`}>
                        warmup {d.warmup.currentDailyLimit}/{d.warmup.targetDailyLimit}/day
                      </div>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {rep && rep.emergencyStop ? (
                      <button
                        className="rounded-md border border-zinc-200 px-2 py-1 text-xs text-zinc-600 dark:border-zinc-700 dark:text-zinc-300 disabled:opacity-40"
                        disabled={pending}
                        onClick={() =>
                          act(() => toggleEmergencyStopAction(projectId, d.id, false))
                        }
                      >
                        Unstop
                      </button>
                    ) : null}
                    {rep && rep.sendingPaused ? (
                      <button
                        className="rounded-md border border-zinc-200 px-2 py-1 text-xs text-zinc-600 dark:border-zinc-700 dark:text-zinc-300 disabled:opacity-40"
                        disabled={pending}
                        onClick={() =>
                          act(() => toggleSendingPausedAction(projectId, d.id, false))
                        }
                      >
                        Resume
                      </button>
                    ) : null}
                    {rep ? (
                      <button
                        className="rounded-md border border-zinc-200 px-2 py-1 text-xs text-zinc-600 dark:border-zinc-700 dark:text-zinc-300 disabled:opacity-40"
                        disabled={pending || rep.emergencyStop}
                        onClick={() =>
                          act(() => toggleSendingPausedAction(projectId, d.id, !rep.sendingPaused))
                        }
                      >
                        {rep.sendingPaused ? 'Paused' : 'Pause'}
                      </button>
                    ) : null}
                    {!d.warmup ? (
                      <button
                        className="rounded-md border border-zinc-200 px-2 py-1 text-xs text-zinc-600 dark:border-zinc-700 dark:text-zinc-300 disabled:opacity-40"
                        disabled={pending}
                        onClick={() => act(() => startWarmupAction(projectId, d.id))}
                      >
                        Warm up
                      </button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        )}
        {note ? <div className={`mx-6 my-3 ${WARN_BOX}`}>{note}</div> : null}
      </div>

      {/* Recent abuse events. */}
      <div className={CARD}>
        <div className="flex items-center justify-between px-6 pt-6 pb-2">
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            Abuse events
          </h2>
          <span className={`text-xs ${SUB}`}>{report?.abuseEvents.length ?? 0}</span>
        </div>
        <p className={`px-6 mb-3 ${SUB}`}>
          Spike detections that tripped a restriction, most recent first.
        </p>
        {!report || report.abuseEvents.length === 0 ? (
          <div className={EMPTY}>No abuse events recorded.</div>
        ) : (
          <div className={DIVIDE}>
            {report.abuseEvents.slice(0, 10).map((e) => (
              <div key={e.id} className="flex items-center justify-between px-6 py-2.5">
                <div className="min-w-0">
                  <span className="text-xs font-medium text-zinc-900 dark:text-zinc-100">
                    {e.type}
                  </span>
                  <div className={`mt-0.5 ${SUB}`}>{JSON.stringify(e.details ?? {})}</div>
                </div>
                <span className={`shrink-0 text-xs tabular-nums ${SUB}`}>
                  {new Date(e.createdAt).toLocaleDateString(undefined, { timeZone: 'UTC', year: 'numeric', month: 'short', day: '2-digit' })}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
