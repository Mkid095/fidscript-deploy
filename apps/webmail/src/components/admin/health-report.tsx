'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';

import { Button, Card, ErrorState, Page, StatusPill } from '@/components/ui';

interface Check {
  id: string;
  name: string;
  category: string;
  status: 'pass' | 'fail' | 'warn' | 'unknown';
  source: 'verified' | 'observed';
  detail: string;
  remediation?: string;
}

interface Report {
  domain: string;
  checks: Check[];
}

const CATEGORY_ORDER = [
  'infrastructure',
  'dns-authentication',
  'reverse-dns',
  'tls',
  'outbound',
  'blocklist',
  'queue',
];

const CATEGORY_LABEL: Record<string, string> = {
  infrastructure: 'Infrastructure',
  'dns-authentication': 'DNS authentication',
  'reverse-dns': 'Reverse DNS',
  tls: 'Transport',
  outbound: 'Outbound',
  blocklist: 'Reputation',
  queue: 'Queue',
};

/**
 * The Mail Health & Deliverability report.
 *
 * Every row is something the server just did: a DNS lookup, a TLS
 * handshake, a blocklist query. The status is what that returned, not what
 * the configuration says it will do. The banner makes the one guarantee no
 * report can make — inbox placement — explicitly out of scope.
 */
export function HealthReport() {
  const [reports, setReports] = useState<Report[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const response = await fetch('/api/health');
    const body = (await response.json().catch(() => ({}))) as {
      reports?: Report[];
      error?: string;
    };
    if (!response.ok) {
      setError(body.error ?? 'The report did not come back.');
    } else {
      setReports(body.reports ?? []);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // The whole-suite roll-up: how many checks are in each state.
  const summary = useMemo(() => {
    const counts = { pass: 0, warn: 0, fail: 0, unknown: 0 };
    for (const report of reports) {
      for (const check of report.checks) counts[check.status] += 1;
    }
    return counts;
  }, [reports]);

  const attention = reports.flatMap((report) =>
    report.checks
      .filter((check) => check.status === 'fail' || check.status === 'warn')
      .map((check) => ({ domain: report.domain, check })),
  );

  return (
    <Page
      title="Mail Health & Deliverability"
      description="Live checks against the network, run moments ago."
      width="wide"
      actions={
        <Button variant="outline" size="sm" onClick={() => void load()} loading={loading}>
          Re-check
        </Button>
      }
    >
      <div className="rounded-lg border border-rail bg-surface-2 p-3 text-xs leading-relaxed text-text-muted">
        These are <strong>verified configuration</strong> checks — what the DNS,
        certificates and blocklists say right now. They do not predict{' '}
        <strong>inbox placement</strong>: that belongs to every receiving
        provider, and no system can guarantee it. A passing report means
        the foundations are in place, not that every message will land in
        the inbox.
      </div>

      {/* The suite at a glance. */}
      {reports.length > 0 ? (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <Metric label="Passing" value={summary.pass} tone="text-success" />
          <Metric label="Warnings" value={summary.warn} tone="text-warning" />
          <Metric label="Failing" value={summary.fail} tone="text-danger" />
          <Metric label="Unknown" value={summary.unknown} tone="text-text-dim" />
        </div>
      ) : null}

      {attention.length > 0 ? (
        <div className="rounded-lg border border-warning/40 bg-warning-soft px-4 py-3 text-xs leading-relaxed text-warning">
          <strong>{attention.length} check{attention.length > 1 ? 's' : ''} need attention.</strong>{' '}
          {attention
            .slice(0, 3)
            .map(({ domain, check }) => `${check.name} on ${domain}`)
            .join(' · ')}
          {attention.length > 3 ? ' …' : ''} The fix for each is shown under its domain.
        </div>
      ) : null}

      {error ? <ErrorState message={error} /> : null}

      {reports.map((report) => {
        const grouped = CATEGORY_ORDER.map((category) => ({
          category,
          checks: report.checks.filter((check) => check.category === category),
        })).filter((group) => group.checks.length > 0);

        return (
          <Card key={report.domain} title={report.domain} className="mt-4">
            {grouped.map((group) => (
              <div key={group.category} className="mb-4 last:mb-0">
                <h3 className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-text-dim">
                  {CATEGORY_LABEL[group.category] ?? group.category}
                </h3>
                <ul className="divide-y divide-rail">
                  {group.checks.map((check) => (
                    <li key={check.id} className="flex items-start gap-3 py-2.5">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-medium text-text">{check.name}</span>
                          <span className="rounded bg-surface-3 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-text-dim">
                            {check.source}
                          </span>
                        </div>
                        <p className="mt-1 text-sm text-text-muted">{check.detail}</p>
                        {check.remediation ? (
                          <p className="mt-1.5 rounded-md bg-surface-2 px-2.5 py-1.5 text-xs text-text">
                            <span className="font-medium text-accent">Fix: </span>
                            {check.remediation}
                          </p>
                        ) : null}
                      </div>
                      <StatusPill status={check.status} className="mt-0.5 shrink-0" />
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </Card>
        );
      })}

      {reports.length === 0 && !loading ? (
        <p className="text-sm text-text-dim">
          No domains to check yet. Add one in the admin area first.
        </p>
      ) : null}

      <div className="mt-2">
        <Link href="/admin" className="text-sm text-accent hover:underline">
          Back to admin
        </Link>
      </div>
    </Page>
  );
}

function Metric({ label, value, tone }: { label: string; value: number; tone: string }) {
  return (
    <div className="rounded-lg border border-rail bg-surface-2 px-4 py-3">
      <div className={`text-2xl font-semibold tabular-nums ${tone}`}>{value}</div>
      <div className="mt-0.5 text-[11px] font-medium uppercase tracking-wide text-text-dim">
        {label} checks
      </div>
    </div>
  );
}
