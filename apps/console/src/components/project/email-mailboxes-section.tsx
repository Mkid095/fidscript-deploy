'use client';

import { useState, useTransition } from 'react';
import {
  ChevronDown,
  Copy,
  Eye,
  EyeOff,
  ExternalLink,
  Inbox,
  KeyRound,
  Mail,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react';

import { CopyButton } from '@/components/design/ui';
import { Dialog, ConfirmDialog } from '@/components/ui/dialog';
import type {
  EmailAlias,
  EmailMailbox,
  EmailMessage,
} from '@/lib/api/email';

import {
  createMailboxAction,
  deleteMailboxAction,
  openWebmailSsoAction,
  resetMailboxPasswordAction,
  resendOnboardingAction,
} from '@/app/(project)/projects/[projectId]/email/actions';

import {
  CARD,
  DIVIDE,
  EMPTY,
  ERROR_BOX,
  INPUT,
  LABEL,
  MONO,
  OK_BOX,
  OK_TEXT,
  SELECT,
  SUB,
  TITLE,
  BTN,
  BTN_GHOST,
  BTN_ICON,
  BTN_PRIMARY,
} from './email-design';

const WARN_NOTICE =
  'rounded-md border border-amber-500/30 bg-amber-500/5 p-3';

/**
 * The mailboxes.
 *
 * A mailbox is an address the mail arrives at, and a place it is read. Its
 * password is set or changed here — the server is asked to confirm it signs
 * in, and "created" is never reported as "verified". The password is shown
 * once and not kept; the list never shows it.
 */
export function EmailMailboxesSection({
  projectId,
  mailboxes,
  domains,
  aliases = [],
  messages = [],
}: {
  projectId: string;
  mailboxes: Array<EmailMailbox & { domain?: string }>;
  domains: string[];
  aliases?: Array<EmailAlias & { domain?: string }>;
  messages?: EmailMessage[];
}) {
  const [createOpen, setCreateOpen] = useState(false);
  const [created, setCreated] = useState<CreatedResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<EmailMailbox | null>(null);
  const [pending, startTransition] = useTransition();

  const webmailUrl =
    process.env.NEXT_PUBLIC_WEBMAIL_URL ?? 'https://webmail.fidscript.com';

  const addressOf = (mailbox: EmailMailbox) =>
    mailbox.domain ? `${mailbox.localPart}@${mailbox.domain}` : mailbox.localPart;

  const confirmDelete = () => {
    if (!deleting) return;
    startTransition(async () => {
      const result = await deleteMailboxAction(projectId, deleting.id);
      if (result.error) setError(result.error);
      setDeleting(null);
    });
  };

  // "Open webmail" lands the person in webmail already signed in as this
  // mailbox: a short-lived link the platform signed, not the login screen.
  // When the sign-on is not configured (no link comes back), it falls back
  // to the plain webmail door and says so.
  const openWebmail = (mailbox: EmailMailbox) =>
    startTransition(async () => {
      setError(null);
      const result = await openWebmailSsoAction(projectId, mailbox.id);
      if (result.url) {
        window.open(result.url, '_blank', 'noopener,noreferrer');
        return;
      }
      setCreated({
        address: addressOf(mailbox),
        password: '',
        message:
          result.error ??
          'Direct sign-on is not configured on this platform, so webmail opened at its sign-in instead — enter the mailbox password there.',
        authVerified: true,
        kind: 'webmail-fallback',
      });
      window.open(webmailUrl, '_blank', 'noopener,noreferrer');
    });

  if (domains.length === 0) {
    return (
      <section className={CARD}>
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-zinc-200 dark:border-zinc-800/80 px-6 py-4">
          <div>
            <h2 className={TITLE}>Mailboxes</h2>
            <p className={`mt-0.5 ${SUB}`}>
              An address the mail arrives at, and a place it is read.
            </p>
          </div>
        </div>
        <div className={EMPTY}>
          A mailbox belongs to a domain. Add the mail domain first, and the
          mailboxes can be made under it.
        </div>
      </section>
    );
  }

  return (
    <section className={CARD}>
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-zinc-200 dark:border-zinc-800/80 px-6 py-4">
        <div>
          <h2 className={TITLE}>Mailboxes</h2>
          <p className={`mt-0.5 ${SUB}`}>
            The addresses you can sign into — each with its own password and a
            place in the webmail.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-xs font-mono tabular-nums text-zinc-500 dark:text-zinc-400">
            {mailboxes.length} mailbox{mailboxes.length === 1 ? '' : 'es'}
          </span>
          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className={`${BTN} ${BTN_PRIMARY}`}
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Create mailbox</span>
          </button>
        </div>
      </div>

      {mailboxes.length === 0 ? (
        <div className={EMPTY}>
          No mailbox yet. Make one — the account holder, the address and the
          password, all at once.
        </div>
      ) : (
        <div className={DIVIDE}>
          {mailboxes.map((mailbox) => (
            <MailboxRow
              key={mailbox.id}
              mailbox={mailbox}
              aliases={aliases}
              messages={messages.filter((message) =>
                (message.to ?? '').includes(mailbox.localPart.toLowerCase()),
              )}
              detailOpen={detailId === mailbox.id}
              onToggleDetail={() =>
                setDetailId(detailId === mailbox.id ? null : mailbox.id)
              }
              onChangePassword={(newPassword) =>
                startTransition(async () => {
                  const result = await resetMailboxPasswordAction(
                    projectId,
                    mailbox.id,
                    newPassword,
                  );
                  if (result.error) {
                    setError(result.error);
                    return;
                  }
                  setError(null);
                  setCreated({
                    address: addressOf(mailbox),
                    password: result.password ?? newPassword,
                    message: result.message,
                    authVerified: result.authVerified ?? false,
                    kind: 'password',
                  });
                })
              }
              onResendOnboarding={() =>
                startTransition(async () => {
                  const result = await resendOnboardingAction(
                    projectId,
                    mailbox.id,
                  );
                  setError(null);
                  setCreated(
                    result.error
                      ? {
                          address: addressOf(mailbox),
                          password: '',
                          message: result.error,
                          authVerified: true,
                          kind: 'onboarding-failed',
                        }
                      : result.sent
                        ? {
                            address: addressOf(mailbox),
                            password: '',
                            message: 'The setup instructions were sent again to the holder’s personal email.',
                            authVerified: true,
                            kind: 'onboarding',
                          }
                        : {
                            address: addressOf(mailbox),
                            password: '',
                            message: result.detail ?? 'The instructions could not be sent.',
                            authVerified: true,
                            kind: 'onboarding-failed',
                          },
                  );
                })
              }
              onOpenWebmail={openWebmail}
              onDelete={() => setDeleting(mailbox)}
            />
          ))}
        </div>
      )}

      {error ? (
        <div className={`${ERROR_BOX} m-6`}>{error}</div>
      ) : null}

      {created ? (
        <CreatedPanel
          result={created}
          webmailUrl={webmailUrl}
          onDismiss={() => setCreated(null)}
        />
      ) : null}

      <CreateMailboxDialog
        open={createOpen}
        projectId={projectId}
        domains={domains}
        busy={pending}
        onClose={() => setCreateOpen(false)}
        onCreated={(result) => {
          setCreateOpen(false);
          setError(result.message ?? null);
          setCreated({
            address: result.address,
            password: result.password,
            message: result.message,
            authVerified: result.authVerified,
            onboarding: result.onboarding,
            kind: 'created',
          });
        }}
      />

      <ConfirmDialog
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        onConfirm={confirmDelete}
        pending={pending}
        title="Remove the mailbox?"
        body={
          deleting
            ? `${addressOf(deleting)} and everything in it will be removed from the mail server. Aliases that forward to it will stop receiving. This cannot be undone.`
            : ''
        }
        confirmLabel="Remove it"
      />
    </section>
  );
}

type CreatedResult = {
  address: string;
  password: string;
  message?: string;
  authVerified: boolean;
  onboarding?: { sent: boolean; error?: string };
  kind:
    | 'created'
    | 'password'
    | 'onboarding'
    | 'onboarding-failed'
    | 'webmail-fallback';
};

/* ── One mailbox: the row, its actions, and the details it carries. ─────── */

function MailboxRow({
  mailbox,
  aliases,
  messages,
  detailOpen,
  onToggleDetail,
  onChangePassword,
  onResendOnboarding,
  onOpenWebmail,
  onDelete,
}: {
  mailbox: EmailMailbox & { domain?: string };
  aliases: Array<EmailAlias & { domain?: string }>;
  messages: EmailMessage[];
  detailOpen: boolean;
  onToggleDetail: () => void;
  onChangePassword: (password: string) => void;
  onResendOnboarding: () => void;
  onOpenWebmail: (mailbox: EmailMailbox) => void;
  onDelete: () => void;
}) {
  const full = mailbox.domain
    ? `${mailbox.localPart}@${mailbox.domain}`
    : mailbox.localPart;
  const holder = mailbox.name?.trim();
  const forwardingIn = aliases.filter((alias) =>
    (alias.targets ?? []).some(
      (target) => target.type === 'mailbox' && target.mailboxId === mailbox.id,
    ),
  );

  return (
    <div className="px-6 py-3.5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={onToggleDetail}
          className="flex min-w-0 flex-1 items-center gap-3 text-left"
        >
          <ChevronDown
            className={`h-3.5 w-3.5 shrink-0 text-zinc-400 transition-transform ${
              detailOpen ? '' : '-rotate-90'
            }`}
          />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className={`${MONO} font-semibold text-zinc-900 dark:text-zinc-100`}>
                {full}
              </span>
              {mailbox.isActive ? (
                <span className="font-medium text-emerald-600 dark:text-emerald-400">
                  Active
                </span>
              ) : (
                <span className="font-medium text-zinc-500 dark:text-zinc-400">
                  Suspended
                </span>
              )}
              {mailbox.authVerifiedAt ? (
                <span className="font-medium text-zinc-400 dark:text-zinc-500">
                  · verified
                </span>
              ) : (
                <span className="font-medium text-amber-600 dark:text-amber-400">
                  · not yet verified
                </span>
              )}
            </div>
            <div className={`mt-0.5 flex flex-wrap gap-x-3 ${SUB}`}>
              <span>{holder ? `held by ${holder}` : 'holder unnamed'}</span>
              <span>{mailbox.domain}</span>
              <span>
                made{' '}
                {new Date(mailbox.createdAt).toLocaleDateString('en-US', {
                  year: 'numeric',
                  month: 'short',
                  day: 'numeric',
                })}
              </span>
            </div>
          </div>
        </button>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => onOpenWebmail(mailbox)}
            className={`${BTN} ${BTN_GHOST} px-3 py-1`}
          >
            <Inbox className="h-3 w-3 text-orange-500" />
            <span>Open webmail</span>
          </button>
          {forwardingIn.length > 0 ? (
            <button
              type="button"
              onClick={onToggleDetail}
              className={`${BTN} ${BTN_GHOST} px-3 py-1`}
            >
              <Mail className="h-3 w-3" />
              <span>
                {forwardingIn.length} alias
                {forwardingIn.length === 1 ? '' : 'es'} forward here
              </span>
            </button>
          ) : null}
          {mailbox.personalEmail ? (
            <button
              type="button"
              onClick={onResendOnboarding}
              className={`${BTN} ${BTN_GHOST} px-3 py-1`}
            >
              <RefreshCw className="h-3 w-3" />
              <span>Resend setup</span>
            </button>
          ) : null}
          <ChangePasswordButton
            onDone={(password) => onChangePassword(password)}
          />
          <button
            type="button"
            onClick={onDelete}
            className={BTN_ICON}
            aria-label={`Remove mailbox ${full}`}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {detailOpen ? (
        <MailboxDetails
          mailbox={mailbox}
          full={full}
          aliases={aliases}
          messages={messages}
        />
      ) : null}
    </div>
  );
}

/**
 * Change the mailbox's password: type one or have one generated, show/hide
 * it with the eye, and set it. The server confirms the new one signs in
 * before the row says so.
 */
function ChangePasswordButton({ onDone }: { onDone: (password: string) => void }) {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [show, setShow] = useState(false);
  const [pending, startTransition] = useTransition();
  const strength = passwordStrength(password);

  function generate() {
    const chars =
      'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%';
    const next = Array.from(
      { length: 16 },
      () => chars[Math.floor(Math.random() * chars.length)],
    ).join('');
    setPassword(next);
    setConfirm(next);
    setShow(true);
  }

  const canSet = password.length >= 8 && password === confirm;

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        className={`${BTN} ${BTN_GHOST} px-3 py-1`}
      >
        <KeyRound className="h-3 w-3" />
        <span>Change password</span>
      </button>
      {open ? (
        <div className="absolute right-0 top-full z-20 mt-2 w-72 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-4 shadow-lg">
          <div>
            <label className={LABEL} htmlFor="mailbox-new-password">
              New password
            </label>
            <div className="flex items-center gap-2">
              <input
                id="mailbox-new-password"
                type={show ? 'text' : 'password'}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder="At least eight characters"
                className={`${INPUT} ${MONO} pr-8`}
              />
              <button
                type="button"
                onClick={() => setShow((value) => !value)}
                aria-label={show ? 'Hide password' : 'Show password'}
                className={`${BTN_ICON} border-0`}
              >
                {show ? (
                  <EyeOff className="h-3.5 w-3.5" />
                ) : (
                  <Eye className="h-3.5 w-3.5" />
                )}
              </button>
            </div>
            <StrengthMeter password={password} strength={strength} />
            <div className="mt-2 flex items-center gap-2">
              <button
                type="button"
                onClick={generate}
                className={`${BTN} ${BTN_GHOST} px-3 py-1.5`}
              >
                Generate
              </button>
              {password ? <CopyButton value={password} label="Copy" /> : null}
            </div>
          </div>
          <div className="mt-3">
            <label className={LABEL} htmlFor="mailbox-new-password-confirm">
              Confirm
            </label>
            <input
              id="mailbox-new-password-confirm"
              type={show ? 'text' : 'password'}
              value={confirm}
              onChange={(event) => setConfirm(event.target.value)}
              placeholder="The same one, again"
              className={`${INPUT} ${MONO}`}
            />
          </div>
          {password.length >= 8 && password !== confirm ? (
            <p className={`${SUB} mt-2 text-rose-600 dark:text-rose-400`}>
              The two do not match yet.
            </p>
          ) : null}
          <button
            type="button"
            disabled={!canSet || pending}
            onClick={() =>
              startTransition(async () => {
                onDone(password);
                setOpen(false);
                setPassword('');
                setConfirm('');
                setShow(false);
              })
            }
            className={`${BTN} ${BTN_PRIMARY} mt-3 w-full`}
          >
            Set it
          </button>
          <p className={`${SUB} mt-2`}>
            The server is asked to sign in with it before the change is
            reported.
          </p>
        </div>
      ) : null}
    </div>
  );
}

/* ── The details a row carries: overview, security, aliases, activity. ─── */

function MailboxDetails({
  mailbox,
  full,
  aliases,
  messages,
}: {
  mailbox: EmailMailbox & { domain?: string };
  full: string;
  aliases: Array<EmailAlias & { domain?: string }>;
  messages: EmailMessage[];
}) {
  const forwardingIn = aliases.filter((alias) =>
    (alias.targets ?? []).some(
      (target) => target.type === 'mailbox' && target.mailboxId === mailbox.id,
    ),
  );
  const recent = messages.slice(0, 5);

  return (
    <div className="mt-3 grid gap-4 border-l-2 border-zinc-200 dark:border-zinc-800 pl-5 sm:grid-cols-2">
      <div>
        <h4 className={`${SUB} mb-2 uppercase tracking-wide`}>Overview</h4>
        <dl className="space-y-1">
          <DetailRow label="Address" value={full} mono />
          <DetailRow label="Holder" value={mailbox.name?.trim() || '—'} />
          <DetailRow label="Domain" value={mailbox.domain ?? '—'} mono />
          <DetailRow
            label="Quota"
            value={`${Math.round(Number(mailbox.quota) / 1024 / 1024)} MB`}
          />
          <DetailRow
            label="Created"
            value={new Date(mailbox.createdAt).toLocaleDateString('en-US', {
              year: 'numeric',
              month: 'short',
              day: 'numeric',
            })}
          />
        </dl>
      </div>

      <div>
        <h4 className={`${SUB} mb-2 uppercase tracking-wide`}>Security</h4>
        <dl className="space-y-1">
          <DetailRow
            label="Password check"
            value={
              mailbox.authVerifiedAt
                ? `last verified ${new Date(
                    mailbox.authVerifiedAt,
                    ).toLocaleDateString('en-US')}`
                : 'not verified yet'
            }
          />
          <DetailRow
            label="Personal email"
            value={mailbox.personalEmail ?? '—'}
            mono
          />
          <DetailRow
            label="Setup instructions"
            value={
              mailbox.onboardingSentAt
                ? `sent ${new Date(
                    mailbox.onboardingSentAt,
                    ).toLocaleDateString('en-US')}`
                : 'not sent'
            }
          />
        </dl>
        <p className={`${SUB} mt-2`}>
          The password is the mailbox&rsquo;s credential. It is shown once when
          set, and the platform keeps no readable copy.
        </p>
      </div>

      <div>
        <h4 className={`${SUB} mb-2 uppercase tracking-wide`}>Aliases</h4>
        {forwardingIn.length === 0 ? (
          <p className={SUB}>
            No alias forwards here. An alias is made in the Aliases section,
            pointed at this mailbox, and it keeps arriving when the mailbox
            itself is untouched.
          </p>
        ) : (
          <ul className="space-y-1">
            {forwardingIn.map((alias) => {
              const aliasFull = alias.domain
                ? `${alias.localPart}@${alias.domain}`
                : alias.localPart;
              return (
                <li key={alias.id} className={`${MONO} ${SUB}`}>
                  {aliasFull} → here
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div>
        <h4 className={`${SUB} mb-2 uppercase tracking-wide`}>Activity</h4>
        {recent.length === 0 ? (
          <p className={SUB}>
            No messages for this address in the platform&rsquo;s records yet.
            Nothing here is invented: it is only what the mail has delivered.
          </p>
        ) : (
          <ul className="space-y-1">
            {recent.map((message) => (
              <li key={message.id} className={`${SUB}`}>
                <span className={`${MONO} text-zinc-700 dark:text-zinc-300`}>
                  {message.subject || '(no subject)'}
                </span>{' '}
                — {message.status}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function DetailRow({
  label,
  value,
  mono,
}: {
  label: string;
  value: string;
  mono?: boolean;
}) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className={SUB}>{label}</dt>
      <dd className={`${mono ? MONO : ''} text-zinc-900 dark:text-zinc-100`}>
        {value}
      </dd>
    </div>
  );
}

/* ── The create-mailbox dialog: the account, the address, the password,
      the summary, and where the holder is told about it. ────────────────── */

function CreateMailboxDialog({
  open,
  onClose,
  projectId,
  domains,
  busy,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  projectId: string;
  domains: string[];
  busy: boolean;
  onCreated: (result: {
    address: string;
    password: string;
    message?: string;
    authVerified: boolean;
    onboarding?: { sent: boolean; error?: string };
  }) => void;
}) {
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [personalEmail, setPersonalEmail] = useState('');
  const [domain, setDomain] = useState(domains[0] ?? '');
  const [localPart, setLocalPart] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [sendOnboarding, setSendOnboarding] = useState(true);
  const [pending, startTransition] = useTransition();
  const strength = passwordStrength(password);
  const holder = [firstName.trim(), lastName.trim()].filter(Boolean).join(' ');
  const preview = localPart.trim() ? `${localPart.trim()}@${domain}` : '';
  const matches = password === confirm;

  function generate() {
    const chars =
      'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%';
    const next = Array.from(
      { length: 16 },
      () => chars[Math.floor(Math.random() * chars.length)],
    ).join('');
    setPassword(next);
    setConfirm(next);
    setShowPassword(true);
  }

  function submit() {
    startTransition(async () => {
      const result = await createMailboxAction(projectId, {
        domain,
        localPart: localPart.trim(),
        password: password || undefined,
        name: holder || undefined,
        firstName: firstName.trim() || undefined,
        lastName: lastName.trim() || undefined,
        personalEmail: personalEmail.trim() || undefined,
        sendOnboarding:
          sendOnboarding && personalEmail.trim() ? true : undefined,
      });
      if (result.error) {
        onCreated({
          address: preview,
          password,
          message: result.error,
          authVerified: false,
        });
        return;
      }
      onCreated({
        address: result.address ?? preview,
        password: result.password ?? password,
        message: result.message,
        authVerified: result.authVerified ?? false,
        onboarding: result.onboarding,
      });
    });
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      wide
      title="Create a mailbox"
      description="The account holder, the address, and the password — one flow, and the server confirms the password signs in before anything is reported ready."
      footer={
        <>
          <button type="button" onClick={onClose} className={`${BTN} ${BTN_GHOST}`}>
            Cancel
          </button>
          <button
            type="button"
            disabled={
              pending ||
              busy ||
              !localPart.trim() ||
              !domain ||
              (password.length > 0 && (password.length < 8 || !matches))
            }
            onClick={submit}
            className={`${BTN} ${BTN_PRIMARY}`}
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{password ? 'Create with this password' : 'Create and generate a password'}</span>
          </button>
        </>
      }
    >
      <div className="space-y-5">
        {/* 1 — the person the account belongs to */}
        <fieldset>
          <legend className={`${TITLE} mb-2`}>Account holder</legend>
          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label className={LABEL} htmlFor="cm-first">
                First name
              </label>
              <input
                id="cm-first"
                type="text"
                value={firstName}
                onChange={(event) => setFirstName(event.target.value)}
                className={`${INPUT}`}
                maxLength={100}
              />
            </div>
            <div>
              <label className={LABEL} htmlFor="cm-last">
                Last name
              </label>
              <input
                id="cm-last"
                type="text"
                value={lastName}
                onChange={(event) => setLastName(event.target.value)}
                className={`${INPUT}`}
                maxLength={100}
              />
            </div>
            <div>
              <label className={LABEL} htmlFor="cm-personal">
                Personal recovery email
              </label>
              <input
                id="cm-personal"
                type="email"
                value={personalEmail}
                onChange={(event) => setPersonalEmail(event.target.value)}
                placeholder="them@theirdomain.com"
                className={`${INPUT} ${MONO}`}
              />
            </div>
          </div>
        </fieldset>

        {/* 2 — the address */}
        <fieldset>
          <legend className={`${TITLE} mb-2`}>Email address</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className={LABEL} htmlFor="cm-domain">
                Domain
              </label>
              <select
                id="cm-domain"
                value={domain}
                onChange={(event) => setDomain(event.target.value)}
                className={`${SELECT} ${MONO}`}
              >
                {domains.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className={LABEL} htmlFor="cm-alias">
                Alias (local part)
              </label>
              <input
                id="cm-alias"
                type="text"
                value={localPart}
                onChange={(event) =>
                  setLocalPart(
                    event.target.value
                      .toLowerCase()
                      .replace(/[^a-z0-9._+-]/g, ''),
                  )
                }
                placeholder="support"
                className={`${INPUT} ${MONO}`}
              />
            </div>
          </div>
          {preview ? (
            <div className="mt-3 flex items-center gap-2 rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 px-3 py-2">
              <Mail className="h-3.5 w-3.5 text-orange-500" />
              <span className={`${MONO} text-xs text-zinc-900 dark:text-zinc-100`}>
                {preview}
              </span>
            </div>
          ) : null}
        </fieldset>

        {/* 3 — the password */}
        <fieldset>
          <legend className={`${TITLE} mb-2`}>Password</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className={LABEL} htmlFor="cm-password">
                Password
              </label>
              <div className="relative">
                <input
                  id="cm-password"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="Leave empty to generate one"
                  maxLength={128}
                  className={`${INPUT} ${MONO} pr-20`}
                />
                <div className="absolute right-2 top-1/2 flex -translate-y-1/2 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setShowPassword((value) => !value)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className={`${BTN_ICON} border-0 p-1`}
                  >
                    {showPassword ? (
                      <EyeOff className="h-3.5 w-3.5" />
                    ) : (
                      <Eye className="h-3.5 w-3.5" />
                    )}
                  </button>
                  {password ? (
                    <CopyButton value={password} label="Copy" />
                  ) : null}
                </div>
              </div>
              <StrengthMeter password={password} strength={strength} />
            </div>
            <div>
              <label className={LABEL} htmlFor="cm-password-confirm">
                Confirm
              </label>
              <input
                id="cm-password-confirm"
                type={showPassword ? 'text' : 'password'}
                value={confirm}
                onChange={(event) => setConfirm(event.target.value)}
                placeholder="The same one, again"
                maxLength={128}
                className={`${INPUT} ${MONO}`}
              />
            </div>
          </div>
          {password.length >= 8 && !matches ? (
            <p className={`${SUB} mt-2 text-rose-600 dark:text-rose-400`}>
              The two do not match yet.
            </p>
          ) : null}
          <div className="mt-2 flex items-center gap-2">
            <button
              type="button"
              onClick={generate}
              className={`${BTN} ${BTN_GHOST} px-3 py-1.5`}
            >
              Generate a strong one
            </button>
          </div>
        </fieldset>

        {/* 4 — the summary, and where the holder is told */}
        <fieldset>
          <legend className={`${TITLE} mb-2`}>Account setup</legend>
          <div className="rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 p-3">
            <dl className="space-y-1 text-xs">
              <div className="flex justify-between gap-3">
                <dt className={SUB}>Holder</dt>
                <dd className="text-zinc-900 dark:text-zinc-100">
                  {holder || '—'}
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className={SUB}>Address</dt>
                <dd className={`${MONO} text-zinc-900 dark:text-zinc-100`}>
                  {preview || '—'}
                </dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className={SUB}>Password</dt>
                <dd className="text-zinc-900 dark:text-zinc-100">
                  {password ? 'the one you set' : 'generated, shown once'}
                </dd>
              </div>
            </dl>
          </div>
          <label className="mt-3 flex cursor-pointer items-start gap-2.5">
            <input
              type="checkbox"
              checked={sendOnboarding}
              disabled={!personalEmail.trim()}
              onChange={(event) => setSendOnboarding(event.target.checked)}
              className="mt-0.5 h-3.5 w-3.5 accent-orange-500"
            />
            <span className="text-xs text-zinc-700 dark:text-zinc-300">
              Send the account setup instructions to the holder&rsquo;s
              personal email
              {!personalEmail.trim() ? (
                <span className={`block ${SUB}`}>
                  — add the personal recovery email above to enable it
                </span>
              ) : null}
            </span>
          </label>
          <p className={`${SUB} mt-2`}>
            The instructions never carry the password — the password is the
            one-time secret shown on this screen.
          </p>
        </fieldset>
      </div>
    </Dialog>
  );
}

/* ── What a successful create / reset / resend says back. ───────────────── */

function CreatedPanel({
  result,
  webmailUrl,
  onDismiss,
}: {
  result: CreatedResult;
  webmailUrl: string;
  onDismiss: () => void;
}) {
  const showPassword =
    result.kind === 'created' || (result.kind === 'password' && result.password);
  const failed = result.kind === 'onboarding-failed';
  const fallback = result.kind === 'webmail-fallback';
  const unverified = result.kind === 'created' && !result.authVerified;
  const warn = failed || unverified || fallback;

  const steps = [
    {
      label: 'Provisioned',
      done: true,
      detail: 'the mail server made it',
    },
    {
      label: 'Auth verified',
      done: result.authVerified,
      detail: result.authVerified
        ? 'the server signed in with the password'
        : 'the server has not confirmed the sign-in yet',
    },
    {
      label: 'Webmail ready',
      done: result.authVerified,
      detail: result.authVerified
        ? 'sign in with the address and the password'
        : 'ready when the auth check answers',
    },
  ];

  return (
    <div
      className={`${
        warn ? WARN_NOTICE : OK_BOX
      } mx-6 mb-6`}
    >
      <div className="flex items-center justify-between gap-3">
        <p
          className={`text-xs font-semibold ${
            warn
              ? 'text-amber-600 dark:text-amber-400'
              : 'text-emerald-600 dark:text-emerald-400'
          }`}
        >
          {result.address}
          {result.kind === 'onboarding'
            ? ' — setup instructions sent'
            : failed
              ? ' — setup instructions could not be sent'
              : fallback
                ? ' — opened at webmail’s sign-in'
                : unverified
                  ? ' is created — not yet verified'
                  : ' is set up'}
        </p>
        <button
          type="button"
          className="text-xs text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100"
          onClick={onDismiss}
        >
          Dismiss
        </button>
      </div>

      {result.kind === 'created' || result.kind === 'password' ? (
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
          {steps.map((step, index) => (
            <div key={step.label} className="flex items-center gap-1.5 text-[11px]">
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  step.done ? 'bg-emerald-500' : 'bg-amber-500'
                }`}
              />
              <span
                className={
                  step.done
                    ? 'font-medium text-zinc-900 dark:text-zinc-100'
                    : 'text-amber-700 dark:text-amber-400'
                }
              >
                {index + 1}. {step.label}
              </span>
              <span className={SUB}>{step.detail}</span>
            </div>
          ))}
        </div>
      ) : null}

      <p className={`mt-2 ${SUB}`}>{result.message}</p>

      {showPassword ? (
        <div className="mt-3 rounded-md border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 p-3">
          <div className="flex items-center justify-between">
            <p className={`${SUB} text-[11px] font-medium uppercase tracking-wide`}>
              Password — shown once, keep it
            </p>
            <CopyButton value={result.password} label="Copy" />
          </div>
          <p className={`mt-0.5 truncate ${MONO} text-xs text-zinc-900 dark:text-zinc-100`}>
            {result.password}
          </p>
        </div>
      ) : null}

      {result.kind === 'created' && result.onboarding ? (
        <p className={`mt-2 ${SUB}`}>
          {result.onboarding.sent
            ? 'The setup instructions were sent to the holder’s personal email.'
            : `The setup instructions were not sent: ${
                result.onboarding.error ?? 'the mail did not answer'
              } — resend from the row when the mail is ready.`}
        </p>
      ) : null}

      <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2 text-[11px]">
        <span className={`${SUB} flex items-center gap-1.5`}>
          <span className="font-mono text-zinc-700 dark:text-zinc-300">
            Webmail
          </span>
          <a
            href={webmailUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 font-medium text-orange-600 dark:text-orange-400 hover:underline"
          >
            <Inbox className="h-3.5 w-3.5" />
            <span>open it</span>
            <ExternalLink className="h-3 w-3" />
          </a>
        </span>
        <span className={`${SUB} flex items-center gap-1.5`}>
          <span>
            IMAP / SMTP sign in with the address and this password — it is the
            mailbox&rsquo;s credential, not your Fidscript account&rsquo;s.
          </span>
        </span>
      </div>
    </div>
  );
}

/* ── Shared: how strong a password reads. ───────────────────────────────── */

function passwordStrength(pw: string): { score: number; label: string } {
  let score = 0;
  if (pw.length >= 8) score += 1;
  if (pw.length >= 12) score += 1;
  if (/[A-Z]/.test(pw) && /[a-z]/.test(pw)) score += 1;
  if (/\d/.test(pw) && /[^A-Za-z0-9]/.test(pw)) score += 1;
  return { score, label: ['Too short', 'Weak', 'Fair', 'Good', 'Strong'][score] };
}

function StrengthMeter({
  password,
  strength,
}: {
  password: string;
  strength: { score: number; label: string };
}) {
  if (password.length === 0) return null;
  const tone =
    strength.score >= 3
      ? 'bg-emerald-500'
      : strength.score === 2
        ? 'bg-amber-500'
        : 'bg-rose-500';
  return (
    <div className="mt-2 flex items-center gap-2">
      <div className="flex flex-1 gap-1">
        {[0, 1, 2, 3].map((segment) => (
          <span
            key={segment}
            className={`h-1 flex-1 rounded-full ${
              segment < strength.score ? tone : 'bg-zinc-200 dark:bg-zinc-700'
            }`}
          />
        ))}
      </div>
      <span className="w-14 text-right text-[11px] text-zinc-500 dark:text-zinc-400">
        {strength.label}
      </span>
    </div>
  );
}
