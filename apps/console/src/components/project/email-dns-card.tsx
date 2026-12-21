'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';

import { CARD, DIVIDE, MONO, P, SUB, TITLE, BTN, BTN_PRIMARY } from './email-design';
import type { EmailDomain, EmailStatus } from '@/lib/api/email';
import { setupEmailAction } from '@/app/(project)/projects/[projectId]/email/actions';

function domainActive(domain: EmailDomain): boolean {
  return (
    domain.status === 'ACTIVE' ||
    (domain.mxVerified &&
      domain.spfVerified &&
      domain.dkimVerified &&
      domain.dmarcVerified)
  );
}

/**
 * The deliverability and DNS.
 *
 * Every row is a check the platform actually ran, against the real status —
 * verified or pending, the host it publishes, and where the mail really
 * lands. A check that could not run is said to be so, not guessed at. When
 * the records are not set, the card carries the one-click that writes them
 * through the project's own DNS connection, instead of just saying so.
 */
export function EmailDnsCard({
  status,
  domains,
  projectId,
  canWriteDns,
}: {
  status: EmailStatus | null;
  domains: EmailDomain[];
  projectId: string;
  canWriteDns: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [note, setNote] = useState<string | null>(null);

  const live = domains.filter(domainActive).length;
  const needsSetup = domains.length > 0 && live === 0;

  const setup = () => {
    setNote(null);
    startTransition(async () => {
      const result = await setupEmailAction(projectId, domains[0]?.domain);
      if (result.error) {
        setNote(result.error);
      } else if (result.status === 'ACTIVE') {
        setNote('The records are set and confirmed.');
      } else {
        setNote('The records were written. They confirm as they spread.');
      }
      await router.refresh();
    });
  };

  const dkimSelector =
    status?.dkim.selectors?.[0]?.split('._domainkey.')[0] ??
    status?.dkim.selector;

  const mxMismatch =
    status !== null &&
    status.mx.actualHost !== null &&
    status.mx.host !== null &&
    status.mx.actualHost !== status.mx.host;

  const rows: Array<{ label: string; value: string; state: 'ok' | 'warn' | 'dim' }> =
    status === null
      ? []
      : [
          {
            label: 'SPF record',
            value: status.spf.verified ? 'Verified' : 'Pending',
            state: status.spf.verified ? 'ok' : 'warn',
          },
          {
            label: 'DKIM signing',
            value:
              status.dkim.verified
                ? `Verified${dkimSelector ? ` · ${dkimSelector}` : ''}`
                : 'Pending',
            state: status.dkim.verified ? 'ok' : 'warn',
          },
          {
            label: 'DMARC policy',
            value: status.dmarc.verified ? 'Verified' : 'Pending',
            state: status.dmarc.verified ? 'ok' : 'warn',
          },
          {
            label: 'MX record',
            value:
              status.mx.verified
                ? `Verified → ${status.mx.host ?? '—'}`
                : 'Pending',
            state: status.mx.verified ? 'ok' : 'warn',
          },
          {
            label: 'SMTP submission',
            value: status.smtpHost ?? '—',
            state: status.smtpHost ? 'ok' : 'dim',
          },
          {
            label: 'JMAP / webmail',
            value: status.jmapUrl ?? '—',
            state: status.jmapUrl ? 'ok' : 'dim',
          },
        ];

  return (
    <section className={`${CARD} ${P}`}>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className={TITLE}>Deliverability &amp; DNS</h2>
          <p className={`mt-0.5 ${SUB}`}>
            The records the mail depends on, as the public DNS says they are.
          </p>
        </div>
        {live > 0 ? (
          <span className="text-xs font-medium text-emerald-600 dark:text-emerald-400">
            {live} domain{live === 1 ? '' : 's'} live
          </span>
        ) : (
          <span className={`text-xs font-medium ${SUB}`}>Not configured</span>
        )}
        {needsSetup && canWriteDns ? (
          <button
            type="button"
            onClick={setup}
            disabled={pending}
            className={`${BTN} ${BTN_PRIMARY} px-3.5 py-1.5`}
          >
            {pending ? 'Setting up…' : 'Set up DNS records'}
          </button>
        ) : null}
        {needsSetup && !canWriteDns ? (
          <span className={`text-xs ${SUB}`}>
            Connect your DNS account to set these up
          </span>
        ) : null}
      </div>

      {note ? (
        <p className="mt-3 text-xs font-medium text-emerald-600 dark:text-emerald-400">
          {note}
        </p>
      ) : null}

      {status === null ? (
        <p className={`mt-4 ${SUB}`}>
          No mail domain is configured yet — add one in the Mail domains
          section below, and the checks run as soon as its records are in
          place.
        </p>
      ) : (
        <>
          <div className={`mt-4 ${DIVIDE} text-xs`}>
            {rows.map((row) => (
              <div
                key={row.label}
                className="flex items-center justify-between gap-4 py-2.5"
              >
                <span className={SUB}>{row.label}</span>
                <span
                  className={`${MONO} ${
                    row.state === 'ok'
                      ? 'font-medium text-emerald-600 dark:text-emerald-400'
                      : row.state === 'warn'
                        ? 'font-medium text-amber-600 dark:text-amber-400'
                        : 'text-zinc-900 dark:text-zinc-100'
                  }`}
                >
                  {row.value}
                </span>
              </div>
            ))}
          </div>

          {mxMismatch ? (
            <p className={`${WARN_NOTE} mt-3`}>
              The MX record points at <code className={MONO}>{status.mx.actualHost}</code>{' '}
              instead of <code className={MONO}>{status.mx.host}</code> — inbound
              mail is going somewhere else.
            </p>
          ) : null}

          {status.checksUnverifiable ? (
            <p className={`mt-3 rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/50 p-3 text-xs text-zinc-500 dark:text-zinc-400`}>
              A check could not run — the zone or the mail server was
              unreachable. The flags above are the last true ones.
            </p>
          ) : null}
        </>
      )}
    </section>
  );
}

const WARN_NOTE =
  'mt-3 rounded-md border border-amber-500/30 bg-amber-500/5 p-3 text-xs text-amber-700 dark:text-amber-400';
