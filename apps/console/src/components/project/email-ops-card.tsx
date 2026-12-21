'use client';

import { useCallback, useEffect, useState } from 'react';
import { CARD, SUB, DIVIDE, MONO, WARN_BOX, EMPTY } from './email-design';

const PROXY = '/console/api/v1';

/**
 * One ops-centre snapshot, read from the API over the auth proxy. Every
 * field comes from persisted platform data (or a fresh SMTP probe) — nothing
 * is mocked. Shapes are loose on purpose: this is an operations read, not a
 * typed contract.
 */
interface OpsSnapshot {
  generatedAt: string;
  domains: Array<{
    id: string;
    domain: string;
    status: string;
    reputation?: {
      reputationScore: number;
      tier: string;
      emergencyStop: boolean;
      sendingPaused: boolean;
    } | null;
  }>;
  dnsPosture: Record<
    string,
    {
      dkim: boolean;
      spf: boolean;
      dmarc: boolean;
      mx: boolean;
      bimi: boolean;
      unverifiable: boolean;
      mxActualHost: string | null;
      dkimNames: string[];
    } | null
  >;
  dkimSelectors: Array<{
    domainId: string;
    name: string;
    state: string;
    publishedAt: string;
    publicConfirmedAt: string | null;
    retiredAt: string | null;
  }>;
  ipVerdicts: Array<{
    ip: string;
    blocklist: string;
    listed: boolean;
    response: string | null;
    checkedAt: string;
  }>;
  delivery: { windowDays: number; delivered: number; bounced: number; failed: number };
  abuseEvents: Array<{ id: string; type: string; severity: string; details: unknown; createdAt: string }>;
  usage: Array<{
    apiKeyId: string;
    sends: number;
    failures: number;
    bounces: number;
    dailyLimit: number;
    blockedUntil: string | null;
    date: string;
  }>;
  mailboxActivity: Array<{ mailbox: string; active: boolean; lastPolledAt: string | null }>;
  platform: {
    probedAt: string;
    smtp: { ok: boolean; host: string; port: number; error?: string };
    ehloHost: string | null;
    outboundIp: string | null;
    dmarcRua: string | null;
    submissionUser: string | null;
  };
}

function ipVerdict(sample: { listed: boolean; response: string | null }): { text: string; cls: string } {
  if (sample.listed) return { text: 'Listed', cls: 'text-rose-600 dark:text-rose-400' };
  const r = sample.response ?? '';
  if (r.startsWith('lookup_error')) return { text: 'Unknown', cls: 'text-zinc-500 dark:text-zinc-400' };
  return { text: 'Clean', cls: 'text-emerald-600 dark:text-emerald-400' };
}

function dnsChip(ok: boolean, label: string): string {
  return ok ? `${label} ✓` : `${label} ✗`;
}

/**
 * The operations centre panel: platform health (SMTP up, the identity chain),
 * per-domain DNS posture, DKIM selector lifecycle, outbound-IP verdicts,
 * delivery outcomes, abuse events, usage vs limit, and mailbox poll activity.
 * Polls every 60s — this is a monitor, not a live ticker.
 */
export function EmailOpsCard({ projectId }: { projectId: string }) {
  const [ops, setOps] = useState<OpsSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`${PROXY}/projects/${projectId}/email/ops?days=30`, {
        cache: 'no-store',
      });
      if (!res.ok) {
        setError(`Operations snapshot unavailable (HTTP ${res.status}).`);
        return;
      }
      setOps(await res.json());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load the operations snapshot.');
    }
  }, [projectId]);

  useEffect(() => {
    load();
    const interval = setInterval(load, 60_000);
    return () => clearInterval(interval);
  }, [load]);

  // Latest blocklist sample per (ip, list).
  const latestIp = new Map<string, OpsSnapshot['ipVerdicts'][number]>();
  for (const s of [...(ops?.ipVerdicts ?? [])].sort((a, b) => a.checkedAt.localeCompare(b.checkedAt))) {
    latestIp.set(`${s.ip}:${s.blocklist}`, s);
  }
  // Latest DKIM row per selector name.
  const dkimByName = new Map<string, OpsSnapshot['dkimSelectors'][number]>();
  for (const s of ops?.dkimSelectors ?? []) dkimByName.set(s.name, s);

  return (
    <div className="space-y-6">
      {/* Platform health — is the mail listener up, and what is the identity chain. */}
      <div className={CARD}>
        <div className="flex items-center justify-between px-6 pt-6 pb-2">
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Platform health</h2>
          <span className={`text-xs ${SUB}`}>{ops ? new Date(ops.generatedAt).toLocaleString(undefined, { timeZone: 'en-US' }) : '…'}</span>
        </div>
        <p className={`px-6 mb-3 ${SUB}`}>
          The live SMTP probe and the identity the outbound mail carries.
        </p>
        {!ops ? (
          <div className={EMPTY}>Loading operations snapshot…</div>
        ) : (
          <div className="px-6 pb-5 space-y-2 text-xs">
            <div className="flex items-center justify-between">
              <span className={MONO}>SMTP {ops.platform.smtp.host}:{ops.platform.smtp.port}</span>
              <span
                className={`font-medium ${
                  ops.platform.smtp.ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
                }`}
              >
                {ops.platform.smtp.ok ? 'Up' : `Down (${ops.platform.smtp.error ?? 'unknown'})`}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className={SUB}>EHLO host</span>
              <span className={`${MONO} text-zinc-700 dark:text-zinc-300`}>{ops.platform.ehloHost ?? '—'}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className={SUB}>Outbound IP</span>
              <span className={`${MONO} text-zinc-700 dark:text-zinc-300`}>{ops.platform.outboundIp ?? '—'}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className={SUB}>Submission account</span>
              <span className={`${MONO} text-zinc-700 dark:text-zinc-300`}>{ops.platform.submissionUser ?? '—'}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className={SUB}>DMARC reports</span>
              <span className={`${MONO} text-zinc-700 dark:text-zinc-300`}>{ops.platform.dmarcRua ?? '—'}</span>
            </div>
          </div>
        )}
      </div>

      {/* Per-domain DNS posture — the current record set, as Cloudflare says. */}
      <div className={CARD}>
        <div className="flex items-center justify-between px-6 pt-6 pb-2">
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Domain DNS posture</h2>
          <span className={`text-xs ${SUB}`}>{ops ? `${Object.keys(ops.dnsPosture).length} domains` : '…'}</span>
        </div>
        <p className={`px-6 mb-3 ${SUB}`}>
          Checked the same way the 15-minute watch checks it — a domain the
          platform cannot verify is shown as such, not as clean.
        </p>
        {!ops ? (
          <div className={EMPTY}>Loading…</div>
        ) : Object.keys(ops.dnsPosture).length === 0 ? (
          <div className={EMPTY}>No email domains yet.</div>
        ) : (
          <div className={DIVIDE}>
            {Object.entries(ops.dnsPosture).map(([domain, posture]) => (
              <div key={domain} className="px-6 py-2.5">
                <div className="text-xs font-medium text-zinc-900 dark:text-zinc-100">{domain}</div>
                {posture === null ? (
                  <div className={`mt-0.5 ${SUB}`}>Not checked</div>
                ) : posture.unverifiable ? (
                  <div className={`mt-0.5 ${SUB}`}>
                    Unverifiable — no zone or no Stalwart DKIM keys for this domain.
                  </div>
                ) : (
                  <div className={`mt-0.5 flex flex-wrap gap-3 text-xs ${MONO}`}>
                    <span className={posture.dkim ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}>
                      {dnsChip(posture.dkim, 'DKIM')}
                    </span>
                    <span className={posture.spf ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}>
                      {dnsChip(posture.spf, 'SPF')}
                    </span>
                    <span className={posture.dmarc ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}>
                      {dnsChip(posture.dmarc, 'DMARC')}
                    </span>
                    <span className={posture.mx ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}>
                      {dnsChip(posture.mx, 'MX')}
                    </span>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* DKIM selector lifecycle — the rotation-reliability state. */}
      <div className={CARD}>
        <div className="flex items-center justify-between px-6 pt-6 pb-2">
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">DKIM selectors</h2>
          <span className={`text-xs ${SUB}`}>{dkimByName.size}</span>
        </div>
        <p className={`px-6 mb-3 ${SUB}`}>
          Each generation Stalwart signs with, whether its TXT is confirmed
          in public DNS, and when it retires.
        </p>
        {dkimByName.size === 0 ? (
          <div className={EMPTY}>No selectors tracked yet — the rotation service records the first generation within five minutes.</div>
        ) : (
          <div className={DIVIDE}>
            {[...dkimByName.values()].map((s) => {
              const confirmed = s.publicConfirmedAt !== null;
              return (
                <div key={s.name} className="flex items-center justify-between gap-2 px-6 py-2.5">
                  <div className="min-w-0">
                    <div className={`truncate text-xs ${MONO} text-zinc-700 dark:text-zinc-300`}>{s.name}</div>
                    <div className={`mt-0.5 ${SUB}`}>
                      {s.state === 'active'
                        ? confirmed
                          ? 'Active · confirmed in public DNS'
                          : 'Active · waiting for public confirmation'
                        : `Retired ${s.retiredAt ? new Date(s.retiredAt).toLocaleDateString(undefined, { timeZone: 'en-US', month: 'short', day: '2-digit' }) : ''}`}
                    </div>
                  </div>
                  <span
                    className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${
                      s.state === 'retired'
                        ? 'bg-zinc-100 text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400'
                        : confirmed
                          ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-400'
                          : 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-400'
                    }`}
                  >
                    {s.state === 'active' ? (confirmed ? 'published' : 'pending') : s.state}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Outbound-IP blocklist verdicts. */}
      <div className={CARD}>
        <div className="flex items-center justify-between px-6 pt-6 pb-2">
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Outbound IP</h2>
          <span className={`text-xs ${SUB}`}>{ops ? new Date(ops.generatedAt).toLocaleTimeString(undefined, { timeZone: 'en-US' }) : '—'}</span>
        </div>
        <p className={`px-6 mb-3 ${SUB}`}>
          The shared sending address on each blocklist the sweep checks, most recent verdict first.
        </p>
        {latestIp.size === 0 ? (
          <div className={EMPTY}>No blocklist samples yet — the first sweep lands within an hour.</div>
        ) : (
          <div className={DIVIDE}>
            {[...latestIp.values()].map((s) => {
              const v = ipVerdict(s);
              return (
                <div key={`${s.ip}:${s.blocklist}`} className="flex items-center justify-between px-6 py-2.5">
                  <span className={`text-xs ${MONO}`}>{s.blocklist}</span>
                  <span className={`text-xs font-medium ${v.cls}`}>{v.text}</span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Delivery outcomes over the window. */}
      <div className={CARD}>
        <div className="flex items-center justify-between px-6 pt-6 pb-2">
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Delivery outcomes</h2>
          <span className={`text-xs ${SUB}`}>{ops ? `${ops.delivery.windowDays} days` : '…'}</span>
        </div>
        {ops ? (
          <div className="grid grid-cols-3 gap-3 px-6 pb-5">
            <div>
              <div className={`text-xs ${SUB}`}>Delivered</div>
              <div className="text-lg font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">{ops.delivery.delivered}</div>
            </div>
            <div>
              <div className={`text-xs ${SUB}`}>Bounced</div>
              <div className="text-lg font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">{ops.delivery.bounced}</div>
            </div>
            <div>
              <div className={`text-xs ${SUB}`}>Failed</div>
              <div className="text-lg font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">{ops.delivery.failed}</div>
            </div>
          </div>
        ) : (
          <div className={EMPTY}>Loading…</div>
        )}
      </div>

      {/* Sending usage vs limit. */}
      <div className={CARD}>
        <div className="flex items-center justify-between px-6 pt-6 pb-2">
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Sending limits</h2>
          <span className={`text-xs ${SUB}`}>{(ops?.usage.length ?? 0) > 0 ? `${ops!.usage.length} key-day${ops!.usage.length === 1 ? '' : 's'}` : '…'}</span>
        </div>
        <p className={`px-6 mb-3 ${SUB}`}>
          Daily sends against each key&apos;s limit; a blocked key is flagged.
        </p>
        {(ops?.usage.length ?? 0) === 0 ? (
          <div className={EMPTY}>No sending recorded in this window.</div>
        ) : (
          <div className={DIVIDE}>
            {(ops?.usage ?? []).slice(0, 10).map((u) => (
              <div key={`${u.apiKeyId}:${u.date}`} className="flex items-center justify-between px-6 py-2.5">
                <div className="min-w-0">
                  <span className={`text-xs ${MONO}`}>{u.apiKeyId.slice(0, 8)}…</span>
                  <div className={`mt-0.5 ${SUB}`}>
                    {new Date(u.date).toLocaleDateString(undefined, { timeZone: 'en-US', month: 'short', day: '2-digit' })}
                  </div>
                </div>
                <div className="shrink-0 text-right">
                  <div className="text-xs tabular-nums text-zinc-900 dark:text-zinc-100">
                    {u.sends}/{u.dailyLimit}
                  </div>
                  {u.blockedUntil ? (
                    <div className={`text-[11px] ${u.blockedUntil > new Date().toISOString() ? 'text-rose-600 dark:text-rose-400' : SUB}`}>
                      blocked until {new Date(u.blockedUntil).toLocaleDateString(undefined, { timeZone: 'en-US', month: 'short', day: '2-digit' })}
                    </div>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Mailbox activity — the last JMAP poll per mailbox. */}
      <div className={CARD}>
        <div className="flex items-center justify-between px-6 pt-6 pb-2">
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Mailbox activity</h2>
          <span className={`text-xs ${SUB}`}>{(ops?.mailboxActivity.length ?? 0) > 0 ? `${ops!.mailboxActivity.length} mailboxes` : '…'}</span>
        </div>
        {(ops?.mailboxActivity.length ?? 0) === 0 ? (
          <div className={EMPTY}>No mailboxes with poll cursors yet.</div>
        ) : (
          <div className={DIVIDE}>
            {(ops?.mailboxActivity ?? []).slice(0, 10).map((m) => (
              <div key={m.mailbox} className="flex items-center justify-between px-6 py-2.5">
                <div className="min-w-0">
                  <div className={`truncate text-xs ${MONO} text-zinc-700 dark:text-zinc-300`}>{m.mailbox}</div>
                </div>
                <div className={`shrink-0 text-right text-xs ${m.lastPolledAt ? 'text-zinc-500 dark:text-zinc-400' : SUB}`}>
                  {m.lastPolledAt
                    ? `polled ${new Date(m.lastPolledAt).toLocaleString(undefined, { timeZone: 'en-US', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit' })}`
                    : 'never polled'}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {error ? <div className={`${WARN_BOX} mx-6 my-3 text-xs`}>{error}</div> : null}
    </div>
  );
}
