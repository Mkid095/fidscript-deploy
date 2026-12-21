'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { browserApi } from '@/lib/api/browser';
import type { EmailActivationStatus } from '@/lib/api/email';
import {
  confirmEmailActivationAction,
  confirmEmailActivationReceivedAction,
  resendEmailVerificationAction,
  setupEmailAction,
  startEmailActivationAction,
} from '@/app/(project)/projects/[projectId]/email/actions';

/**
 * The self-hosted webmail activation, as the person sees it.
 *
 * It is the console's mirror of a persisted backend state machine: every
 * step here is a read of the run, and the only things it can do are move
 * that run forward. A refresh, a close, or a restart lands on the same step,
 * because the truth is the run, not this component.
 */

const TERMINAL = ['ACTIVE', 'FAILED', 'ACTION_REQUIRED'];
const PROGRESS = [
  { key: 'dns', label: 'Write the DNS records' },
  { key: 'propagation', label: 'Wait for DNS propagation' },
  { key: 'services', label: 'Check the mail services' },
  { key: 'mailbox', label: 'Provision the test mailbox' },
  { key: 'verification', label: 'Send the verification mail' },
  { key: 'confirm', label: 'You confirm receipt' },
];
const STATE_TO_STEP: Record<string, number> = {
  CONFIGURING_DNS: 0,
  WAITING_FOR_PROPAGATION: 1,
  VERIFYING_DNS: 1,
  VERIFYING_MAIL_SERVICES: 2,
  PROVISIONING_TEST_MAILBOX: 3,
  SENDING_VERIFICATION: 4,
  AWAITING_USER_CONFIRMATION: 5,
  ACTIVE: 6,
};

function friendlyVendor(vendor: string | null | undefined): string | null {
  if (!vendor) return null;
  const map: Record<string, string> = {
    vercel: 'Vercel',
    netlify: 'Netlify',
    heroku: 'Heroku',
    'fly-io': 'Fly.io',
    'github-pages': 'GitHub Pages',
    aws: 'Amazon Web Services',
    resend: 'Resend',
    sendgrid: 'SendGrid',
    ses: 'Amazon SES',
    mailgun: 'Mailgun',
    'google-workspace': 'Google Workspace',
    'microsoft-365': 'Microsoft 365',
    zoho: 'Zoho',
  };
  return map[vendor.toLowerCase()] ?? vendor;
}

export function EmailActivationWizard({
  projectId,
  emailDomainId,
  canWriteDns,
  initialStatus,
  projectDomainNames = [],
}: {
  projectId: string;
  emailDomainId: string | null;
  canWriteDns: boolean;
  initialStatus: EmailActivationStatus | null;
  /** The domains the project already owns (primary first) — the one it mails on. */
  projectDomainNames?: string[];
}) {
  const [status, setStatus] = useState<EmailActivationStatus | null>(initialStatus);
  const [busy, setBusy] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const router = useRouter();
  const panel = useRef<HTMLDivElement | null>(null);

  const refresh = useCallback(async () => {
    if (!emailDomainId) return;
    const s = await browserApi.get<EmailActivationStatus | null>(
      `/projects/${projectId}/email/domains/${emailDomainId}/activation`,
    ).catch(() => null);
    setStatus(s);
  }, [projectId, emailDomainId]);

  // Poll while a run is live and not waiting on the person: the backend
  // worker drives it, and this is just the mirror catching up.
  useEffect(() => {
    const live = status && !TERMINAL.includes(status.state);
    if (!live || !['WAITING_FOR_PROPAGATION', 'VERIFYING_DNS', 'VERIFYING_MAIL_SERVICES', 'PROVISIONING_TEST_MAILBOX', 'SENDING_VERIFICATION'].includes(status!.state)) {
      return;
    }
    const id = setInterval(refresh, 10_000);
    return () => clearInterval(id);
  }, [status, refresh]);

  const act = async (fn: () => Promise<{ ok?: boolean; error?: string }>) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    const result = await fn();
    if (result.error) setError(result.error);
    else if (result.ok) setNotice('Done — watching it spread now.');
    setBusy(false);
  };

  // ── no mail domain yet. The mail rides on the project's own name (from
  // the domains page) and its subdomains — so when that name exists, the
  // setup happens right here: one write of the four records. Only a
  // project with no name at all is sent to the domains page to get one.
  const noDomain = !emailDomainId && !initialStatus;
  const projectDomainName = projectDomainNames[0] ?? null;
  if (noDomain) {
    if (dismissed) return null;
  const setupMain = async () => {
    if (!projectDomainName) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    const result = await setupEmailAction(projectId, projectDomainName);
    setBusy(false);
    if (result.error) {
      setError(result.error);
      return;
    }
    // The domain now exists server-side: the re-render lands the page on
    // the guided run's truth, and the card below tracks the records as
    // they confirm.
    setNotice(
      result.status === 'ACTIVE'
        ? `Set up ${projectDomainName} — the records are confirmed.`
        : `Set up ${projectDomainName} — the records confirm as they spread.`,
    );
    await router.refresh();
  };
    return (
      <div
        ref={panel}
        id="email-activation"
        className="p-5 rounded-lg border border-zinc-200 bg-white dark:border-zinc-800/80 dark:bg-zinc-900/40 space-y-4"
      >
        <div>
          <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            Turn on email for this project
          </h3>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            {projectDomainName ? (
              <>
                The mail will ride on <span className="font-mono">{projectDomainName}</span>{' '}
                — the project&apos;s own name — and on the subdomains of it,
                so a mailbox for a subdomain does not need its own project.
                Nothing outside that name can carry its mail.
              </>
            ) : (
              <>
                Email is off because there is no registered domain yet. A
                project&apos;s mail rides on its own name — connect one on the
                domains page and the records are written there.
              </>
            )}
          </p>
        </div>

        <div className="flex items-center gap-2">
          {projectDomainName ? (
            <button
              type="button"
              disabled={busy}
              onClick={setupMain}
              className="px-3.5 py-1.5 text-xs font-medium rounded-md bg-orange-500 hover:bg-orange-600 disabled:opacity-40 text-white"
            >
              {busy ? 'Working…' : `Set up ${projectDomainName}`}
            </button>
          ) : (
            <Link
              href={`/projects/${projectId}/domains`}
              className="px-3.5 py-1.5 text-xs font-medium rounded-md bg-orange-500 hover:bg-orange-600 text-white"
            >
              Go to the domains page
            </Link>
          )}
          <button
            type="button"
            onClick={() => setDismissed(true)}
            className="px-3.5 py-1.5 text-xs font-medium rounded-md border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 transition-colors"
          >
            Not now
          </button>
        </div>

        {error ? (
          <p className="text-xs text-rose-600 dark:text-rose-400">{error}</p>
        ) : null}
        {notice ? (
          <p className="text-xs text-emerald-600 dark:text-emerald-400">{notice}</p>
        ) : null}
      </div>
    );
  }

  // A domain exists but nothing is live: the guided set-up below.
  const settled = status && TERMINAL.includes(status.state) && status.state !== 'ACTIVE';
  if (dismissed || (settled && status!.state !== 'ACTION_REQUIRED')) {
    if (settled && status!.state === 'ACTION_REQUIRED') {
      // fall through to render the actionable error below
    } else {
      return null;
    }
  }

  const state = status?.state ?? 'DISCOVERING';
  const stepIndex = STATE_TO_STEP[state] ?? -1;
  const site = friendlyVendor(status?.detectedWebsite);
  const mail = friendlyVendor(status?.detectedEmail);

  return (
    <div
      ref={panel}
      id="email-activation"
      className="p-5 rounded-lg border border-zinc-200 bg-white dark:border-zinc-800/80 dark:bg-zinc-900/40 space-y-4"
    >
      {state === 'DISCOVERING' || state === 'AWAITING_CONFIRMATION' ? (
        <Notice
          state={state}
          site={site}
          mail={mail}
          canWriteDns={canWriteDns}
          confirmations={status?.confirmations ?? []}
          busy={busy}
          onStart={() =>
            act(() => startEmailActivationAction(projectId, emailDomainId!))
          }
          onConfirm={() =>
            act(() => confirmEmailActivationAction(projectId, emailDomainId!))
          }
          onDismiss={() => setDismissed(true)}
        />
      ) : null}

      {(state !== 'DISCOVERING' && state !== 'AWAITING_CONFIRMATION') ? (
        <div className="space-y-4">
          <div>
            <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              {state === 'ACTIVE'
                ? 'Your Fidscript Email is ready'
                : 'Setting up your Fidscript Email'}
            </h3>
            <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
              The records the mail depends on, as the authoritative zone says
              they are.
            </p>
          </div>

          {state !== 'ACTIVE' ? (
            <ol className="space-y-1.5">
              {PROGRESS.map((item, index) => {
                const done = index < stepIndex || state === 'ACTIVE';
                const current = index === stepIndex;
                return (
                  <li
                    key={item.key}
                    className="flex items-center gap-2 text-xs"
                  >
                    <span
                      className={`flex h-4 w-4 items-center justify-center rounded-full ${
                        done
                          ? 'bg-emerald-500 text-white'
                          : current
                            ? 'bg-orange-500 text-white'
                            : 'bg-zinc-200 dark:bg-zinc-700'
                      }`}
                    >
                      {done ? <Check className="h-3 w-3" /> : current ? <Copy className="h-2.5 w-2.5" /> : ''}
                    </span>
                    <span
                      className={
                        done
                          ? 'text-zinc-500 dark:text-zinc-400'
                          : current
                            ? 'font-medium text-zinc-900 dark:text-zinc-100'
                            : 'text-zinc-400 dark:text-zinc-500'
                      }
                    >
                      {item.label}
                    </span>
                    {current ? (
                      <span className="text-[11px] text-zinc-400 dark:text-zinc-500">
                        in progress
                      </span>
                    ) : null}
                  </li>
                );
              })}
            </ol>
          ) : null}

          {state === 'AWAITING_USER_CONFIRMATION' ? (
            <div className="rounded-md border border-zinc-200 dark:border-zinc-800 p-4 space-y-3">
              <p className="text-xs text-zinc-600 dark:text-zinc-300">
                We submitted the verification mail to{' '}
                <span className="font-mono">{status?.targetUserEmail}</span> from{' '}
                <span className="font-mono">{status?.testMailbox}</span>. Check
                your inbox and spam folder.
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    act(() =>
                      confirmEmailActivationReceivedAction(projectId, emailDomainId!),
                    )
                  }
                  className="px-3 py-1.5 text-xs font-medium rounded-md bg-orange-500 hover:bg-orange-600 disabled:opacity-40 text-white"
                >
                  {busy ? 'Working…' : 'I received the email'}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    act(() =>
                      resendEmailVerificationAction(projectId, emailDomainId!),
                    )
                  }
                  className="px-3 py-1.5 text-xs font-medium rounded-md border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 transition-colors disabled:opacity-40"
                >
                  Resend verification email
                </button>
              </div>
            </div>
          ) : null}

          {state === 'ACTIVE' ? (
            <div className="rounded-md border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/50 dark:bg-emerald-950/20 p-4 text-xs text-emerald-700 dark:text-emerald-400">
              Your domain is now connected to Fidscript&apos;s self-hosted mail.
              You can create mailboxes and aliases under it.
            </div>
          ) : null}

          {state === 'FAILED' || state === 'ACTION_REQUIRED' ? (
            <div className="rounded-md border border-rose-200 dark:border-rose-900/60 bg-rose-50/50 dark:bg-rose-950/20 p-4 space-y-2">
              <p className="text-xs text-rose-700 dark:text-rose-400">
                {status?.lastError ?? 'Something stopped the setup.'}
              </p>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  act(() => confirmEmailActivationAction(projectId, emailDomainId!))
                }
                className="px-3 py-1.5 text-xs font-medium rounded-md border border-rose-200 dark:border-rose-900/60 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors disabled:opacity-40"
              >
                {busy ? 'Working…' : 'Retry'}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {error ? (
        <p className="text-xs text-rose-600 dark:text-rose-400">{error}</p>
      ) : null}
      {notice ? (
        <p className="text-xs text-emerald-600 dark:text-emerald-400">{notice}</p>
      ) : null}
    </div>
  );
}

/** The "is it connected yet" notice + the confirm step. */
function Notice({
  state,
  site,
  mail,
  canWriteDns,
  confirmations,
  busy,
  onStart,
  onConfirm,
  onDismiss,
}: {
  state: string;
  site: string | null;
  mail: string | null;
  canWriteDns: boolean;
  confirmations: Array<{ type: string; name: string; existing: string[]; reason?: string }>;
  busy: boolean;
  onStart: () => void;
  onConfirm: () => void;
  onDismiss: () => void;
}) {
  const detected = [site && `your site was on ${site}`, mail && `your mail was on ${mail}`]
    .filter(Boolean)
    .join(' · ');

  return (
    <div className="space-y-3">
      <div>
        <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          Your domain isn’t connected to Fidscript Webmail yet
        </h3>
        <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
          To create mailboxes and use your own self-hosted webmail, the
          domain’s mail records have to point at Fidscript’s mail
          infrastructure.
          {detected ? (
            <>
              {' '}
              We detected that {detected}.
            </>
          ) : null}{' '}
          {mail ? (
            'You can keep using it for transactional mail — activating Fidscript mail adds its own records alongside it.'
          ) : null}
        </p>
      </div>

      {!canWriteDns ? (
        <p className="text-xs text-amber-600 dark:text-amber-400">
          Connect your DNS account on the Domains page and the platform can
          write these records for you. Until then, set them by hand at your
          registrar.
        </p>
      ) : null}

      {confirmations.length > 0 ? (
        <div className="rounded-md border border-amber-200 dark:border-amber-900/60 bg-amber-50/50 dark:bg-amber-950/20 p-3 space-y-1">
          <p className="text-xs font-medium text-amber-700 dark:text-amber-400">
            Activating will change these records
          </p>
          {confirmations.map((c, i) => (
            <p key={i} className="text-[11px] text-zinc-600 dark:text-zinc-300 font-mono">
              {c.type} {c.name}
              {c.existing.length > 0 ? ` (now: ${c.existing.join(', ')})` : ''}
            </p>
          ))}
        </div>
      ) : null}

      <div className="flex items-center gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={state === 'AWAITING_CONFIRMATION' ? onConfirm : onStart}
          className="px-3.5 py-1.5 text-xs font-medium rounded-md bg-orange-500 hover:bg-orange-600 disabled:opacity-40 text-white"
        >
          {busy
            ? 'Working…'
            : state === 'AWAITING_CONFIRMATION'
              ? 'Confirm and set up'
              : 'Set up Fidscript Email'}
        </button>
        <button
          type="button"
          onClick={onDismiss}
          className="px-3.5 py-1.5 text-xs font-medium rounded-md border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 transition-colors"
        >
          Not now
        </button>
      </div>
    </div>
  );
}
