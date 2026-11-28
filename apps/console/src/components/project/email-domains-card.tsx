'use client';

import { useEffect, useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Plus, ShieldCheck } from 'lucide-react';

import { CopyButton } from '@/components/design/ui';
import type {
  EmailDomain,
  EmailStatus,
} from '@/lib/api/email';

import {
  addEmailDomainAction,
  setupEmailAction,
  verifyEmailDomainAction,
} from '@/app/(project)/projects/[projectId]/email/actions';

import {
  CARD,
  DIVIDE,
  EMPTY,
  ERROR_BOX,
  INPUT,
  LABEL,
  MONO,
  SUB,
  TITLE,
  WARN_BOX,
  BTN,
  BTN_GHOST,
  BTN_PRIMARY,
} from './email-design';

const RECORD_PURPOSES = ['MX', 'SPF', 'DKIM', 'DMARC'] as const;
type Purpose = (typeof RECORD_PURPOSES)[number];

function isDomainActive(domain: EmailDomain): boolean {
  return (
    domain.status === 'ACTIVE' ||
    (domain.mxVerified &&
      domain.spfVerified &&
      domain.dkimVerified &&
      domain.dmarcVerified)
  );
}

function recordValue(
  purpose: Purpose,
  domain: EmailDomain,
  status: EmailStatus | null,
): string {
  const isPrimary = status !== null && status.domain === domain.domain;
  if (!isPrimary) return '—';
  switch (purpose) {
    case 'MX':
      return status.mx.host ?? '—';
    case 'DKIM':
      return status.dkim.publicKey ?? '—';
    default:
      return '—';
  }
}

function recordName(
  purpose: Purpose,
  domain: EmailDomain,
  status: EmailStatus | null,
): string {
  switch (purpose) {
    case 'DKIM': {
      // The live selectors first — they rotate; the stored one can lag.
      const selector =
        status?.dkim.selectors?.[0]?.split('._domainkey.')[0] ??
        status?.dkim.selector ??
        domain.dkimSelector ??
        'selector';
      return `${selector}._domainkey.${domain.domain}`;
    }
    case 'DMARC':
      return `_dmarc.${domain.domain}`;
    default:
      return domain.domain;
  }
}

function recordVerified(purpose: Purpose, domain: EmailDomain): boolean {
  switch (purpose) {
    case 'MX':
      return domain.mxVerified;
    case 'SPF':
      return domain.spfVerified;
    case 'DKIM':
      return domain.dkimVerified;
    case 'DMARC':
      return domain.dmarcVerified;
  }
}

/**
 * The domains the mail is for.
 *
 * Each domain shows the four records it needs, with the value where the
 * platform holds one, and what is actually confirmed — a record that has not
 * been checked reads "pending" and never reads "done". One click writes all
 * four through the project's own DNS connection; re-checking asks the public
 * DNS what it says now.
 */
export function EmailDomainsCard({
  projectId,
  domains,
  status,
  canWriteDns,
}: {
  projectId: string;
  domains: EmailDomain[];
  status: EmailStatus | null;
  canWriteDns: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [working, setWorking] = useState(false);
  const [adding, setAdding] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(
    null,
  );

  const waiting = domains.some((domain) => !isDomainActive(domain));

  /**
   * While the records are not all confirmed, the screen asks the public DNS
   * for the truth itself — every half minute, until every record is
   * verified. A re-check that fails is not the end of the world: the next
   * tick tries again, and the numbers the screen shows are still the last
   * true ones.
   */
  useEffect(() => {
    if (!waiting) return;
    const tick = () => {
      void (async () => {
        for (const domain of domains) {
          if (isDomainActive(domain)) continue;
          const result = await verifyEmailDomainAction(projectId, domain.id);
          if (!result.error) {
            await router.refresh();
            return; // the new data decides whether there is a next tick
          }
        }
      })();
    };
    const interval = setInterval(tick, 30_000);
    return () => clearInterval(interval);
  }, [waiting, domains, projectId, router]);

  const verify = (domainId: string) => {
    setNote(null);
    startTransition(async () => {
      const result = await verifyEmailDomainAction(projectId, domainId);
      if (result.error) {
        setNote({ ok: false, text: result.error });
      } else {
        setNote({
          ok: true,
          text: 'The records were checked against the public DNS.',
        });
      }
    });
  };

  const publish = (domain: EmailDomain) => {
    setNote(null);
    setWorking(true);
    startTransition(async () => {
      const result = await setupEmailAction(projectId, domain.domain);
      setWorking(false);
      if (result.error) {
        setNote({ ok: false, text: result.error });
      } else if (result.status === 'ACTIVE') {
        setNote({ ok: true, text: 'The records are set and confirmed.' });
      } else {
        setNote({
          ok: true,
          text: 'The records were written. They confirm as they spread.',
        });
      }
    });
  };

  return (
    <section id="email-domains" className={`${CARD} p-0`}>
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-zinc-200 dark:border-zinc-800/80 px-6 py-4">
        <div>
          <h2 className={TITLE}>Mail domains</h2>
          <p className={`mt-0.5 ${SUB}`}>
            The addresses the mail comes from and goes to. Each needs four DNS records.
          </p>
        </div>
        <span className="text-xs font-mono tabular-nums text-zinc-500 dark:text-zinc-400">
          {domains.length} domain{domains.length === 1 ? '' : 's'}
        </span>
      </div>

      {domains.length === 0 ? (
        <div className={EMPTY}>
          No mail domain yet. A mail domain is the address your mail comes
          from and goes to. It needs four DNS records before a message can
          leave.
        </div>
      ) : (
        <div className={DIVIDE}>
          {domains.map((domain) => {
            const active = isDomainActive(domain);
            return (
              <div key={domain.id} className="px-6 py-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                        {domain.domain}
                      </span>
                      {active ? (
                        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-600 dark:text-emerald-400">
                          <ShieldCheck className="h-3.5 w-3.5" />
                          <span>Active</span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-600 dark:text-amber-400">
                          <span>{domain.status.toLowerCase()}</span>
                        </span>
                      )}
                    </div>
                    <div className={`mt-0.5 ${SUB}`}>
                      {active
                        ? 'It sends and receives.'
                        : 'Mail cannot be sent or received until the records below are confirmed.'}
                    </div>
                  </div>
                </div>

                <div className="mt-3 overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-zinc-200 dark:border-zinc-800/80 text-zinc-500 dark:text-zinc-400">
                        <th className="py-2 pr-4 font-medium">Record</th>
                        <th className="py-2 pr-4 font-medium">Name</th>
                        <th className="hidden py-2 pr-4 font-medium md:table-cell">
                          Value
                        </th>
                        <th className="py-2 text-right font-medium">Status</th>
                      </tr>
                    </thead>
                    <tbody className={DIVIDE}>
                      {RECORD_PURPOSES.map((purpose) => {
                        const value = recordValue(purpose, domain, status);
                        const verified = recordVerified(purpose, domain);
                        return (
                          <tr key={purpose}>
                            <td className="py-2.5 pr-4 text-zinc-900 dark:text-zinc-100">
                              {purpose}
                            </td>
                            <td className={`py-2.5 pr-4 ${MONO} text-zinc-500 dark:text-zinc-400`}>
                              {recordName(purpose, domain, status)}
                            </td>
                            <td className="hidden py-2.5 pr-4 md:table-cell">
                              <div className="flex min-w-0 items-center gap-2">
                                <span className={`truncate ${MONO} text-zinc-500 dark:text-zinc-400`}>
                                  {value}
                                </span>
                                {value !== '—' ? (
                                  <CopyButton value={value} label="Copy" />
                                ) : null}
                              </div>
                            </td>
                            <td className="py-2.5 text-right">
                              {verified ? (
                                <span className="font-medium text-emerald-600 dark:text-emerald-400">
                                  Verified
                                </span>
                              ) : (
                                <span className="font-medium text-amber-600 dark:text-amber-400">
                                  Pending
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {active === false &&
                status !== null &&
                status.domain === domain.domain &&
                status.mx.actualHost &&
                status.mx.actualHost !== status.mx.host ? (
                  <div className={`${WARN_BOX} mt-3`}>
                    Mail is going somewhere else:{' '}
                    <code className={MONO}>{status.mx.actualHost}</code> instead of{' '}
                    <code className={MONO}>{status.mx.host ?? `mail.${domain.domain}`}</code> —
                    publishing replaces it.
                  </div>
                ) : null}

                {active === false &&
                status !== null &&
                status.domain === domain.domain &&
                status.checksUnverifiable ? (
                  <div className={`mt-3 rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/50 p-3 text-xs text-zinc-500 dark:text-zinc-400`}>
                    The records could not be checked yet — the zone or the mail
                    server was unreachable. The flags above are the last true ones.
                  </div>
                ) : null}

                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {canWriteDns && !active ? (
                    <button
                      type="button"
                      onClick={() => publish(domain)}
                      disabled={working}
                      className={`${BTN} ${BTN_PRIMARY}`}
                    >
                      {working ? 'Publishing…' : 'Publish via Cloudflare'}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => verify(domain.id)}
                    disabled={pending}
                    className={`${BTN} ${BTN_GHOST}`}
                  >
                    {pending ? 'Checking…' : 'Re-check the records'}
                  </button>
                  {canWriteDns ? (
                    <span className={SUB}>
                      DNS changes can take up to 48 hours to spread.
                      {waiting
                        ? ' Checking again every half minute until everything is confirmed.'
                        : ''}
                    </span>
                  ) : (
                    <Link
                      href={`/projects/${projectId}/domains`}
                      className="text-xs font-medium text-orange-600 dark:text-orange-400 hover:underline"
                    >
                      Connect your DNS account, and the platform writes them for
                      you
                    </Link>
                  )}
                </div>

                {note ? (
                  <p
                    className={`mt-2 text-xs font-medium ${
                      note.ok
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-rose-600 dark:text-rose-400'
                    }`}
                  >
                    {note.text}
                  </p>
                ) : null}
              </div>
            );
          })}
        </div>
      )}

      <div className="border-t border-zinc-200 dark:border-zinc-800/80 px-6 py-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className={SUB}>
            The project&apos;s name is the one the mail rides on; another is
            only for mail that belongs to something else.
          </p>
          <button
            type="button"
            onClick={() => setAdding((open) => !open)}
            className={`${BTN} ${BTN_GHOST} px-3 py-1.5`}
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{adding ? 'Close' : 'Add another domain'}</span>
          </button>
        </div>
      </div>

      {adding ? <AddDomainForm projectId={projectId} onDone={() => setAdding(false)} /> : null}
    </section>
  );
}

/**
 * A second domain, when the project wants one — a panel under the card, not
 * another card at the end of the scroll.
 *
 * The platform answers with the records to set; the owner sets them where
 * they live, and the records get checked on the same card.
 */
function AddDomainForm({
  projectId,
  onDone,
}: {
  projectId: string;
  onDone: () => void;
}) {
  const router = useRouter();
  const [domain, setDomain] = useState('');
  const [steps, setSteps] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const add = () => {
    setError(null);
    setSteps(null);
    startTransition(async () => {
      const result = await addEmailDomainAction(projectId, domain);
      if (result.error) {
        setError(result.error);
      } else {
        setSteps(result.steps ?? []);
        setDomain('');
        await router.refresh();
      }
    });
  };

  return (
    <div className="border-t border-zinc-200 dark:border-zinc-800/80 p-6">
      <div className="max-w-xl space-y-4">
        <div>
          <label className={LABEL} htmlFor="new-domain">
            The domain
          </label>
          <input
            id="new-domain"
            type="text"
            value={domain}
            onChange={(event) => setDomain(event.target.value)}
            placeholder="store.example.com"
            autoFocus
            className={`${INPUT} ${MONO}`}
          />
        </div>

        {error ? <div className={ERROR_BOX}>{error}</div> : null}

        {steps && steps.length > 0 ? (
          <div className="rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/50 p-3">
            <p className={`text-xs font-medium text-zinc-700 dark:text-zinc-300`}>
              Set these at your registrar, then check the records:
            </p>
            <ul className={`mt-2 space-y-1 ${MONO} text-xs text-zinc-900 dark:text-zinc-100`}>
              {steps.map((step, index) => (
                <li key={index}>{step}</li>
              ))}
            </ul>
          </div>
        ) : null}

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={add}
            disabled={!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(domain.trim()) || pending}
            className={`${BTN} ${BTN_PRIMARY} px-3 py-1.5`}
          >
            {pending ? 'Adding…' : 'Add the domain'}
          </button>
          <button
            type="button"
            onClick={onDone}
            className="text-xs text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100"
          >
            Dismiss
          </button>
        </div>
      </div>
    </div>
  );
}
