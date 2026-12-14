'use client';

import { useCallback, useEffect, useState } from 'react';

import { Button, Card, CopyButton, EmptyState, ErrorState, StatusPill } from '@/components/ui';
import { DailyStrip, VolumeChart } from './volume-chart';

interface Suppressed {
  address: string;
  reason: string;
  note?: string;
  untilAt: string | null;
  recordedAt: string;
}

interface UsageData {
  windowDays: number;
  totals: { sent: number; rejected: number };
  hourly: Array<{ bucket: string; sent: number; rejected: number }>;
  daily: Array<{ day: string; sent: number; rejected: number }>;
  topMailboxes: Array<{ mailbox: string; sent: number; rejected: number }>;
  suppressed: Suppressed[];
}

/**
 * The Usage tab: what went out, who sent it, and the addresses the
 * platform will never send to again. Everything is the application's own
 * counters — observed, not predicted.
 */
export function UsagePanel() {
  const [data, setData] = useState<UsageData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [clearing, setClearing] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    const response = await fetch('/api/admin/usage');
    const body = (await response.json().catch(() => ({}))) as UsageData & { error?: string };
    if (!response.ok) {
      setError(body.error ?? 'The usage report did not come back.');
    } else {
      setData(body);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function clearSuppression(address: string) {
    setClearing(address);
    const response = await fetch('/api/admin/usage', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ address }),
    });
    setClearing(null);
    if (!response.ok) return;
    void load();
  }

  if (error) {
    return <ErrorState message={error} action={<Button variant="outline" size="sm" onClick={() => void load()}>Try again</Button>} />;
  }
  if (!data) {
    return <p className="text-sm text-text-dim">Loading the usage report…</p>;
  }

  const hourlyPoints = data.hourly.map((h) => ({
    label: h.bucket.slice(11, 16),
    sent: h.sent,
    rejected: h.rejected,
  }));
  const dailyPoints = data.daily.map((d) => ({
    label: d.day.slice(5),
    sent: d.sent,
    rejected: d.rejected,
  }));
  const deliveryRate =
    data.totals.sent + data.totals.rejected > 0
      ? Math.round((data.totals.sent / (data.totals.sent + data.totals.rejected)) * 100)
      : null;

  return (
    <div className="space-y-6">
      {/* The thirty-day numbers, up top. */}
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <Metric label={`Sent · ${data.windowDays}d`} value={data.totals.sent.toLocaleString()} />
        <Metric label="Rejected" value={data.totals.rejected.toLocaleString()} />
        <Metric label="Delivery rate" value={deliveryRate === null ? '—' : `${deliveryRate}%`} />
        <Metric label="Suppressed addresses" value={String(data.suppressed.length)} />
      </div>

      <Card title="Send volume — last 24 hours" description="The hourly sent and refused counters, the rate-limit window.">
        <VolumeChart
          points={hourlyPoints}
          ariaLabel="Hourly send volume, last 24 hours"
          labelEvery={3}
        />
      </Card>

      <Card title={`Send volume — last ${data.daily.length} days`}>
        <DailyStrip points={dailyPoints} ariaLabel="Daily send volume" />
      </Card>

      {data.topMailboxes.length > 0 ? (
        <Card title="Busiest mailboxes" description="Who is doing the sending, over the window.">
          <ul className="divide-y divide-rail">
            {data.topMailboxes.map((mailbox) => (
              <li key={mailbox.mailbox} className="flex items-center justify-between gap-3 py-2.5">
                <span className="truncate font-mono text-sm text-text">{mailbox.mailbox}</span>
                <span className="shrink-0 font-mono text-xs text-text-dim">
                  {mailbox.sent.toLocaleString()} sent · {mailbox.rejected.toLocaleString()} rejected
                </span>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      <Card
        title="Suppressed addresses"
        description="Recipients the platform refuses to send to — a hard bounce, a repeated soft bounce, or a complaint. Clearing one lets mail reach it again."
      >
        {data.suppressed.length === 0 ? (
          <EmptyState
            title="Nothing suppressed"
            body="Addresses land here automatically when a send is refused. There is nothing to clear."
          />
        ) : (
          <ul className="divide-y divide-rail">
            {data.suppressed.map((row) => (
              <li key={row.address} className="flex flex-wrap items-center gap-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate font-mono text-sm text-text">{row.address}</span>
                    <StatusPill
                      status={reasonTone(row.reason)}
                      source="observed"
                    />
                  </div>
                  <p className="mt-0.5 text-xs text-text-dim">
                    {reasonLabel(row.reason)}
                    {row.note ? ` · ${row.note}` : ''}
                    {row.untilAt
                      ? ` · until ${new Date(row.untilAt).toLocaleDateString()}`
                      : ' · permanent'}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <CopyButton text={row.address} label="address" />
                  <Button
                    variant="ghost"
                    size="sm"
                    loading={clearing === row.address}
                    onClick={() => void clearSuppression(row.address)}
                    className="text-danger hover:bg-danger-soft"
                  >
                    Clear
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-rail bg-surface-2 px-4 py-3">
      <div className="text-2xl font-semibold tabular-nums text-text">{value}</div>
      <div className="mt-0.5 text-[11px] font-medium uppercase tracking-wide text-text-dim">
        {label}
      </div>
    </div>
  );
}

function reasonLabel(reason: string): string {
  const map: Record<string, string> = {
    'hard-bounce': 'Hard bounce — the receiving server said the address does not exist',
    'soft-bounce-repeat': 'Repeated soft bounces — the address kept failing',
    complaint: 'The recipient (or its provider) marked it unwanted',
    admin: 'Suppressed by an administrator',
  };
  return map[reason] ?? 'Suppressed';
}

function reasonTone(reason: string): 'pass' | 'fail' | 'warn' | 'unknown' {
  if (reason === 'hard-bounce') return 'fail';
  if (reason === 'complaint') return 'warn';
  if (reason === 'admin') return 'unknown';
  return 'warn';
}

