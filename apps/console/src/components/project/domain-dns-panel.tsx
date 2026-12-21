'use client';

import { useState, useTransition } from 'react';

import { CopyButton } from '@/components/design/ui';
import { ErrorState } from '@/components/ui/feedback';
import type { DnsRecord } from '@/lib/api/domains';
import type { Domain } from '@/lib/api/resources';

import {
  autoConfigureDnsAction,
  verifyDomainAction,
} from '@/app/(project)/projects/[projectId]/domains/actions';

/**
 * The DNS Configuration tab of the domains page.
 *
 * Per domain: the records the platform needs, each with its live status —
 * "Check now" re-reads the real verdict from the platform, "Write the
 * records" is the auto path (only when the project's DNS account is
 * connected), and the manual path is the record table itself: copy a row,
 * set it at the provider, then "Check now" detects it. A record that is
 * right but orange-clouded (proxied) is called out, because a proxied
 * record fronts the platform's IP with a Cloudflare IP and the browser
 * never sees the platform's certificate.
 */
export function DomainDnsPanel({
  projectId,
  domains,
  recordsByDomain,
  canWrite,
}: {
  projectId: string;
  domains: Domain[];
  recordsByDomain: Record<string, DnsRecord[]>;
  canWrite: boolean;
}) {
  const [pending, startTransition] = useTransition();
  type RunResult = { ok?: boolean; error?: string; dnsStatus?: string; sslStatus?: string };
  const [results, setResults] = useState<Record<string, RunResult>>({});
  const [busy, setBusy] = useState<string | null>(null);

  const run = (domainId: string, action: () => Promise<RunResult>) => {
    setResults((prev) => ({ ...prev, [domainId]: {} }));
    setBusy(domainId);
    startTransition(async () => {
      const result = await action();
      setResults((prev) => ({ ...prev, [domainId]: result }));
      setBusy(null);
    });
  };

  if (domains.length === 0) {
    return (
      <div className="rounded-lg border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-zinc-900/40">
        <p className="text-xs text-zinc-500">No domains yet — add one on the Status tab and its records will appear here.</p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {!canWrite ? (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
          No DNS account is connected, so the platform cannot write the
          records for you. Copy the rows below to your provider manually —
          &ldquo;Check now&rdquo; detects them the moment they propagate. Connect an
          account on the Settings tab to get the one-click path.
        </div>
      ) : null}

      {domains.map((domain) => {
        const records = recordsByDomain[domain.id] ?? [];
        const result = results[domain.id];
        const proxied = records.find((r) => r.status && r.status !== 'ok' && r.notes?.toLowerCase().includes('switch'));
        return (
          <section
            key={domain.id}
            className="rounded-lg border border-zinc-200 bg-white p-4 dark:border-zinc-800/80 dark:bg-zinc-900/40"
          >
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
              <div className="font-mono text-xs text-zinc-700 dark:text-zinc-300">{domain.domain}</div>
              <div className="flex items-center gap-2">
                {canWrite ? (
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() =>
                      run(domain.id, async () => {
                        const r = await autoConfigureDnsAction(projectId, domain.id);
                        return r;
                      })
                    }
                    className="rounded-md bg-zinc-900 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900"
                  >
                    Write the records
                  </button>
                ) : null}
                <button
                  type="button"
                  disabled={pending}
                  onClick={() =>
                    run(domain.id, async () => {
                      const r = await verifyDomainAction(projectId, domain.id);
                      return r;
                    })
                  }
                  className="rounded-md border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-700 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-300"
                >
                  Check now
                </button>
              </div>
            </div>

            {proxied ? (
              <div className="mb-3 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
                One of the records is fronted by the provider proxy
                (orange-clouded). Switch it to DNS-only — the proxy fronts
                the platform IP with the provider one, so browsers never
                reach the platform certificate. The connection only
                works once it is off.
              </div>
            ) : null}

            {result?.ok ? (
              <div className="mb-3 text-xs text-zinc-600 dark:text-zinc-400">
                Last check: DNS {result.dnsStatus ?? '—'}
                {result.sslStatus ? ` · SSL ${result.sslStatus}` : ''}. The
                records below re-read their live status on the next refresh.
              </div>
            ) : null}
            {result?.error ? (
              <div className="mb-3">
                <ErrorState message={result.error} />
              </div>
            ) : null}

            {records.length === 0 ? (
              <p className="text-xs text-zinc-500">
                No records are expected for this name yet.
              </p>
            ) : (
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-zinc-200 text-zinc-500 dark:border-zinc-800">
                    <th className="py-1.5 pr-3 font-medium">Type</th>
                    <th className="py-1.5 pr-3 font-medium">Name</th>
                    <th className="py-1.5 pr-3 font-medium">Value</th>
                    <th className="py-1.5 pr-3 font-medium">TTL</th>
                    <th className="py-1.5 pr-3 font-medium">Status</th>
                    <th className="py-1.5 font-medium" />
                  </tr>
                </thead>
                <tbody>
                  {records.map((record) => (
                    <tr key={`${record.type}-${record.name}`} className="border-b border-zinc-100 last:border-0 dark:border-zinc-800/60">
                      <td className="py-2 pr-3 font-mono text-zinc-700 dark:text-zinc-300">{record.type}</td>
                      <td className="py-2 pr-3 font-mono text-zinc-700 dark:text-zinc-300">{record.name}</td>
                      <td className="max-w-md truncate py-2 pr-3 font-mono text-zinc-600 dark:text-zinc-400" title={record.value}>
                        {record.value}
                      </td>
                      <td className="py-2 pr-3 text-zinc-500">{record.ttl ?? 300}</td>
                      <td className="py-2 pr-3">
                        {record.status === 'ok' ? (
                          <span className="text-emerald-600 dark:text-emerald-400">verified</span>
                        ) : record.status === 'missing' ? (
                          <span className="text-red-600 dark:text-red-400">missing</span>
                        ) : (
                          <span className="text-amber-600 dark:text-amber-400">pending</span>
                        )}
                      </td>
                      <td className="py-2">
                        <CopyButton value={record.value} label="Copy value" />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {busy === domain.id ? (
              <p className="mt-2 text-xs text-zinc-400">Working…</p>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}
