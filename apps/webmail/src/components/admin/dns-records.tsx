'use client';

import { useCallback, useEffect, useState } from 'react';

import { Button, Card, CopyButton, ErrorState, TextInput } from '@/components/ui';

interface DomainRecords {
  name: string;
  hasDnsZone: boolean;
  dkimSelectors: string[];
  records: Array<{ type: string; host: string; value: string; note?: string }>;
}

/**
 * The DNS reference for a domain: the exact MX / SPF / DKIM / DMARC / PTR
 * records to publish at the DNS provider. These are *expected* values the
 * admin copies out; the Mail health page is what verifies, live, that the
 * published records actually answer.
 */
export function DnsRecordsCard({ domains }: { domains: string[] }) {
  const [target, setTarget] = useState(domains[0] ?? '');
  const [data, setData] = useState<{
    domains: DomainRecords[];
    mailHost: string;
    publicIp: string | null;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async (domain: string) => {
    if (!domain) {
      setData({ domains: [], mailHost: '', publicIp: null });
      return;
    }
    setLoading(true);
    setError(null);
    const query = domain ? `?domain=${encodeURIComponent(domain)}` : '';
    const response = await fetch(`/api/admin/dns-records${query}`);
    const body = (await response.json().catch(() => ({}))) as {
      domains?: DomainRecords[];
      mailHost?: string;
      publicIp?: string | null;
      error?: string;
    };
    setLoading(false);
    if (!response.ok) {
      setError(body.error ?? 'The records did not come back.');
    } else {
      setData({ domains: body.domains ?? [], mailHost: body.mailHost ?? '', publicIp: body.publicIp ?? null });
    }
  }, []);

  useEffect(() => {
    void load(target);
  }, [target, load]);

  // Keep the selection valid when the domain list changes.
  useEffect(() => {
    if (domains.length && !domains.includes(target)) setTarget(domains[0]);
  }, [domains, target]);

  const record = data?.domains.find((d) => d.name === target);

  return (
    <Card
      title="DNS records to publish"
      description="Copy these to your DNS provider. Mail health checks them live and says which are answering."
    >
      {domains.length === 0 ? (
        <p className="text-sm text-text-dim">Add a domain first.</p>
      ) : (
        <div className="space-y-4">
          <div>
            <label className="mb-1.5 block text-xs font-medium text-text-muted">Domain</label>
            <TextInput
              list="dns-domain-options"
              value={target}
              onChange={(e) => {
                setTarget(e.target.value);
                void load(e.target.value);
              }}
              placeholder={domains[0]}
            />
            <datalist id="dns-domain-options">
              {domains.map((d) => (
                <option key={d} value={d} />
              ))}
            </datalist>
          </div>

          {error ? <ErrorState message={error} /> : null}

          {record ? (
            <div className="space-y-3">
              <div className="rounded-lg border border-rail bg-surface-2 p-3 text-xs text-text-muted">
                <span className="font-mono text-text">{record.name}</span>
                {record.hasDnsZone
                  ? ' · generated DNS zone'
                  : ' · external DNS'}
                {data?.publicIp ? (
                  <>
                    {' '}
                    · relay <span className="font-mono text-text">{data.publicIp}</span>
                  </>
                ) : null}
              </div>
              <ul className="space-y-2">
                {record.records.map((row, i) => (
                  <li key={i} className="rounded-lg border border-rail p-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="rounded bg-surface-3 px-1.5 py-0.5 font-mono text-[11px] font-medium text-text">
                        {row.type}
                      </span>
                      <CopyButton text={`${row.host}\t${row.value}`} label={`${row.type} record`} />
                    </div>
                    <div className="mt-2 flex items-start gap-2">
                      <code className="shrink-0 font-mono text-xs text-text-muted">{row.host}</code>
                      <code className="min-w-0 break-all rounded bg-surface-2 px-2 py-1 font-mono text-xs text-text">
                        {row.value}
                      </code>
                    </div>
                    {row.note ? (
                      <p className="mt-1.5 text-xs leading-relaxed text-text-dim">{row.note}</p>
                    ) : null}
                  </li>
                ))}
              </ul>
              <Button
                variant="outline"
                size="sm"
                loading={loading}
                onClick={() => void load(target)}
              >
                Refresh
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </Card>
  );
}
