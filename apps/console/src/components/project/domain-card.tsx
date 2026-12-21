'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Trash2 } from 'lucide-react';

import { CopyButton } from '@/components/design/ui';
import { ErrorState } from '@/components/ui/feedback';
import type { DnsRecord } from '@/lib/api/domains';

import {
  autoConfigureDnsAction,
  removeDomainAction,
  verifyDomainAction,
} from '@/app/(project)/projects/[projectId]/domains/actions';

/**
 * One domain, and the records that point it at the platform.
 *
 * The records and their status come straight from the API — nothing here is
 * marked verified by the console. When the account that holds the domain is
 * connected, the platform can write the records itself, and say what it did.
 */
export function DomainCard({
  projectId,
  domainId,
  domain,
  status: statusRaw,
  records,
  canWrite,
  sslStatus: sslStatusRaw,
  sslExpiresAt,
  proxy,
  hasDeployment,
}: {
  projectId: string;
  domainId: string;
  domain: string;
  status: string;
  records: DnsRecord[];
  canWrite: boolean;
  /** Where the certificate stands: pending, issuing, active, failed. */
  sslStatus?: string;
  /** When the certificate really expires, as the HTTPS check read it. */
  sslExpiresAt?: string | null;
  /** Whether the name answers through Cloudflare, straight, or unknown. */
  proxy?: 'proxied' | 'dns_only' | 'unknown' | undefined;
  /** Whether a deployment is attached — a name without one cannot answer yet. */
  hasDeployment?: boolean;
}) {
  // The API returns these lowercase; the checks want a shape they can trust.
  const status = statusRaw?.toLowerCase() ?? 'pending';
  const sslStatus = sslStatusRaw?.toLowerCase() ?? 'pending';
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [pending, startTransition] = useTransition();
  const router = useRouter();

  const run = (
    action: () => Promise<{ ok?: boolean; error?: string }>,
    message: string,
  ) => {
    setError(null);
    setNotice(null);
    startTransition(async () => {
      const result = await action();
      if (result.error) {
        setError(result.error);
        return;
      }
      setNotice(message);
    });
  };

  // "Check the records": the platform's verdict is kept and said back, so
  // the screen tells the truth about what actually happened. The rows below
  // re-read their live status the moment the page refreshes.
  const check = () => {
    setError(null);
    setNotice(null);
    startTransition(async () => {
      const result = await verifyDomainAction(projectId, domainId);
      if (result.error) {
        setError(result.error);
        return;
      }
      setNotice(
        checkNotice(
          result.dnsStatus,
          result.sslStatus,
          result.healthStatus,
          hasDeployment,
        ),
      );
      router.refresh();
    });
  };

  // "Remove this domain": the name is released — the platform's records are
  // restored to their originals and dropped, and the project answers on
  // nothing until a new name is added.
  const remove = () => {
    setError(null);
    setNotice(null);
    startTransition(async () => {
      const result = await removeDomainAction(projectId, domainId);
      setConfirmRemove(false);
      if (result.error) {
        setError(result.error);
        return;
      }
      router.refresh();
    });
  };

  // The records, grouped by the service they serve — website routing, the
  // mail records, and the ownership proof. The mail group is the one the
  // Emails page also keys off, so it is shown here rather than dropped.
  const groups: Array<{ key: string; label: string; records: DnsRecord[] }> = [
    {
      key: 'deployment',
      label: 'Website',
      records: records.filter((record) => record.category === 'deployment'),
    },
    {
      key: 'email',
      label: 'Mail',
      records: records.filter((record) => record.category === 'email'),
    },
    {
      key: 'verification',
      label: 'Verification',
      records: records.filter((record) => record.category === 'verification'),
    },
  ].filter((group) => group.records.length > 0);
  const shownCount = groups.reduce((sum, group) => sum + group.records.length, 0);

  return (
    <section className="p-6 rounded-lg border border-zinc-200 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/40 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
            {domain}
          </h2>
          <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
            {headline(status, sslStatus, hasDeployment)}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-4 text-xs tabular-nums">
          {proxy === 'proxied' ? (
            <span className="font-mono text-zinc-500 dark:text-zinc-400">
              Proxied
            </span>
          ) : null}
          {proxy === 'dns_only' ? (
            <span className="font-mono text-zinc-500 dark:text-zinc-400">
              DNS only
            </span>
          ) : null}
          {sslStatus === 'active' && sslExpiresAt ? (
            <span className="font-mono text-emerald-600 dark:text-emerald-400">
              SSL · expires {new Date(sslExpiresAt).toLocaleDateString()}
            </span>
          ) : null}
          <span
            className={`font-medium ${
              status === 'active'
                ? 'text-emerald-600 dark:text-emerald-400'
                : status === 'broken' || status === 'failed'
                  ? 'text-rose-600 dark:text-rose-400'
                  : 'text-zinc-500 dark:text-zinc-400'
            }`}
          >
            {statusLabel(status, hasDeployment)}
          </span>
        </div>
      </div>

      {shownCount > 0 ? (
        <div className="space-y-3">
          <div className="text-xs text-zinc-500 dark:text-zinc-400">
            {canWrite
              ? 'These records point the domain at the platform:'
              : 'Set these at your registrar:'}
          </div>

          {groups.map((group) => (
            <div key={group.key}>
              <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-zinc-400 dark:text-zinc-500">
                {group.label}
              </div>
              <div className="rounded-md border border-zinc-200 dark:border-zinc-800 divide-y divide-zinc-200 dark:divide-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/60">
                {group.records.map((record, index) => (
                  <div
                    key={`${record.type}-${record.name}-${index}`}
                    className="px-4 py-2.5 text-xs font-mono"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <span className="font-semibold text-orange-600 dark:text-orange-400 w-12 shrink-0">
                          {record.type}
                        </span>
                        <span className="text-zinc-900 dark:text-zinc-100 truncate max-w-[200px]">
                          {record.name}
                        </span>
                      </div>

                      <div className="flex items-center gap-3 min-w-0 ml-auto">
                        <span className="text-zinc-500 dark:text-zinc-400 truncate max-w-xs">
                          {record.value || '—'}
                        </span>
                        {record.value ? <CopyButton value={record.value} /> : null}
                        <RecordStatus status={record.status} />
                      </div>
                    </div>
                    {record.notes ? (
                      <p className="mt-1.5 font-sans text-[11px] text-zinc-500 dark:text-zinc-400">
                        {record.notes}
                      </p>
                    ) : null}
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      ) : null}

      {sslStatus === 'issuing' || status === 'tls_pending' ? (
        <p className="text-xs text-sky-600 dark:text-sky-400">
          Securing the name: the certificate is being issued. This usually
          takes a few minutes — no action needed.
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-2 pt-1">
        {canWrite ? (
          <button
            type="button"
            disabled={pending}
            onClick={() =>
              run(
                () => autoConfigureDnsAction(projectId, domainId),
                'The records were written. They take a moment to spread.',
              )
            }
            className="px-3.5 py-1.5 text-xs font-medium rounded-md border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 transition-colors disabled:opacity-40"
          >
            {pending ? 'Working…' : 'Write the records'}
          </button>
        ) : null}
        <button
          type="button"
          disabled={pending}
          onClick={check}
          className="px-3.5 py-1.5 text-xs font-medium rounded-md border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 transition-colors disabled:opacity-40"
        >
          {pending ? 'Checking…' : 'Check the records'}
        </button>
        {confirmRemove ? (
          <span className="inline-flex items-center gap-2">
            <span className="text-xs text-rose-600 dark:text-rose-400">
              Release {domain}? The records the platform wrote are restored
              to their original values.
            </span>
            <button
              type="button"
              disabled={pending}
              onClick={remove}
              className="px-3 py-1.5 text-xs font-medium rounded-md bg-rose-500 hover:bg-rose-600 disabled:opacity-40 text-white"
            >
              {pending ? 'Removing…' : 'Remove'}
            </button>
            <button
              type="button"
              onClick={() => setConfirmRemove(false)}
              className="px-3 py-1.5 text-xs font-medium rounded-md border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 transition-colors"
            >
              Cancel
            </button>
          </span>
        ) : (
          <button
            type="button"
            disabled={pending}
            onClick={() => setConfirmRemove(true)}
            className="px-3.5 py-1.5 text-xs font-medium rounded-md border border-rose-200 dark:border-rose-900/60 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors disabled:opacity-40 inline-flex items-center gap-1"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Remove
          </button>
        )}
      </div>

      {error ? <ErrorState message={error} /> : null}
      {notice ? (
        <p className="text-xs text-emerald-600 dark:text-emerald-400">
          {notice}
        </p>
      ) : null}
    </section>
  );
}

/**
 * What a check just found, in the words of the situation.
 *
 * The check is the source of truth — the card says what the platform saw,
 * not that it was looked at. A domain the reconciliation worker has already
 * promoted reads "all live"; one still working reads exactly which step it
 * is in.
 */
function checkNotice(
  dnsStatus?: string,
  sslStatus?: string,
  healthStatus?: string,
  hasDeployment?: boolean,
): string {
  const dns = dnsStatus?.toLowerCase() ?? '';
  const ssl = sslStatus?.toLowerCase() ?? '';
  const health = healthStatus?.toLowerCase() ?? '';

  if (health === 'failed' || dns === 'failed' || dns === 'broken') {
    return 'Something is not answering yet — look at the record rows for what is missing.';
  }
  if (dns === 'tls_pending' || ssl === 'issuing') {
    return 'DNS and routing are confirmed. The certificate is being issued — that takes a few minutes.';
  }
  if (dns === 'active' && ssl === 'active') {
    return 'All records are live and the domain answers over HTTPS.';
  }
  if (dns === 'active' && ssl !== 'active') {
    return 'The records are live and it answers; the certificate is still settling.';
  }
  if (dns === 'ownership_pending') {
    return 'The records are not set yet — the domain is still waiting on DNS.';
  }
  if (dns === 'validating' && !hasDeployment) {
    return 'The records are confirmed; nothing is deployed on this name yet.';
  }
  if (health === 'healthy') {
    return 'All records are live and the domain is healthy.';
  }
  return 'The records were checked; the domain is settling. Check again in a moment.';
}

/**
 * A record's status, as the API says it is.
 *
 * The console never marks a record verified itself — the check does.
 */
function RecordStatus({ status }: { status?: 'ok' | 'missing' | 'pending' }) {
  if (status === 'ok') {
    return (
      <span className="font-sans font-medium text-emerald-600 dark:text-emerald-400">
        verified
      </span>
    );
  }
  if (status === 'missing') {
    return (
      <span className="font-sans font-medium text-rose-600 dark:text-rose-400">
        missing
      </span>
    );
  }
  return (
    <span className="font-sans font-medium text-amber-600 dark:text-amber-400">
      pending
    </span>
  );
}

/** What the domain's state means, in the words of the situation. */
function headline(
  status: string,
  ssl: string | undefined,
  hasDeployment?: boolean,
): string {
  if (status === 'active' && ssl === 'active') {
    return 'It answers over HTTPS, with a valid certificate.';
  }
  if (status === 'active') return 'It answers.';
  if (status === 'broken')
    return 'It stopped answering — is the deployment running?';
  if (status === 'failed')
    return 'It is not answering, though something is deployed on it.';
  if (!hasDeployment && (status === 'validating' || status === 'pending')) {
    return 'The records point here. Deploy something on it, and it answers.';
  }
  return 'It is not answering yet.';
}

/** A state label that says the situation, not the database value. */
function statusLabel(status: string, hasDeployment?: boolean): string {
  const s = status.toLowerCase();
  if (s === 'ownership_pending') return 'Awaiting DNS';
  if (s === 'validating' && !hasDeployment) return 'Waiting for a deployment';
  if (s === 'tls_pending') return 'Securing';
  if (s === 'active') return 'Active';
  return s;
}
