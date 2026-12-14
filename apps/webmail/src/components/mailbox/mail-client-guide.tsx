'use client';

import { useState } from 'react';
import {
  AlertCircle,
  Check,
  Copy,
  Globe,
  Laptop,
  Mail,
  Server,
  ShieldCheck,
  Smartphone,
  Terminal,
} from 'lucide-react';

import { cn } from '@/components/mail/cn';
import type { MailClientConfig } from '@/lib/mailbox/api';

/**
 * The "use this account in other apps" guide: the live server details the
 * account actually connects with, plus a device-by-device walkthrough
 * (Outlook, Apple Mail, Thunderbird, Android, everything else) that is
 * populated from the real IMAP/SMTP config — never from a static example.
 *
 * The webmail itself talks JMAP and needs none of this; this is for the
 * desktop and mobile apps that speak IMAP in and SMTP out.
 */

type GuideId = 'outlook' | 'apple' | 'thunderbird' | 'android' | 'other';

interface GuideStep {
  title: string;
  detail: string;
}

interface SpecRow {
  label: string;
  value: string;
  /** The value is worth the copy button (hosts, ports, addresses). */
  copyable?: boolean;
}

/** One copyable value with its quiet "Copied" confirmation. */
function CopyValue({ value, label = 'Copy' }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // The clipboard API is unavailable; the value is still selectable.
    }
  }
  return (
    <button
      type="button"
      onClick={() => void handleCopy()}
      className={cn(
        'inline-flex shrink-0 items-center gap-1 rounded border px-2 py-1 text-[11px] font-medium transition-colors',
        copied
          ? 'border-ok-subtle bg-ok-subtle text-ok'
          : 'border-hairline bg-surface-subtle text-ink-muted hover:bg-surface-hover',
      )}
      title={`Copy ${value}`}
    >
      {copied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
      <span>{copied ? 'Copied' : label}</span>
    </button>
  );
}

/** A spec row: a faint label, the value (mono when it is a setting), and
    an optional copy button. */
function Row({ row }: { row: SpecRow }) {
  return (
    <div className="flex items-center justify-between gap-2 px-4 py-2.5">
      <span className="text-xs text-ink-muted">{row.label}</span>
      <div className="flex min-w-0 items-center gap-2">
        <span className={cn('truncate text-sm', row.copyable ? 'font-mono text-ink-strong' : 'text-ink')}>
          {row.value}
        </span>
        {row.copyable ? <CopyValue value={row.value} /> : null}
      </div>
    </div>
  );
}

/** The live connection details: credentials, the IMAP/SMTP faces, and the
    STARTTLS fallbacks, all from the account's own config. */
function SpecSection({ email, clients }: { email: string; clients: MailClientConfig }) {
  const [copiedAll, setCopiedAll] = useState(false);
  const login = clients.imap.username;

  function copyAll() {
    const summary = [
      `FIDScript Webmail — mail client configuration`,
      `Account address: ${email}`,
      `Authentication username: ${login}`,
      `Password: ${clients.passwordNote}`,
      '',
      `Incoming server (IMAP): ${clients.imap.host}`,
      `IMAP port: ${clients.imap.port}`,
      `IMAP security: ${clients.imap.security}`,
      '',
      `Outgoing server (SMTP): ${clients.smtp.host}`,
      `SMTP port: ${clients.smtp.port}`,
      `SMTP security: ${clients.smtp.security}`,
      clients.smtp.auth ? 'Outgoing authentication: required (same username & password)' : '',
      clients.imap.starttls
        ? `STARTTLS fallback — IMAP ${clients.imap.starttls.port} (${clients.imap.starttls.security})`
        : '',
      clients.smtp.starttls
        ? `STARTTLS fallback — SMTP ${clients.smtp.starttls.port} (${clients.smtp.starttls.security})`
        : '',
    ]
      .filter((line) => line !== '')
      .join('\n');
    navigator.clipboard
      .writeText(summary)
      .then(() => {
        setCopiedAll(true);
        window.setTimeout(() => setCopiedAll(false), 2000);
      })
      .catch(() => {});
  }

  const imapRows: SpecRow[] = [
    { label: 'Host', value: clients.imap.host, copyable: true },
    { label: 'Port', value: String(clients.imap.port), copyable: true },
    { label: 'Encryption', value: clients.imap.security },
    { label: 'Username', value: clients.imap.username, copyable: true },
  ];
  const smtpRows: SpecRow[] = [
    { label: 'Host', value: clients.smtp.host, copyable: true },
    { label: 'Port', value: String(clients.smtp.port), copyable: true },
    { label: 'Encryption', value: clients.smtp.security },
    { label: 'Log in', value: clients.smtp.auth ? 'Yes' : 'No' },
    { label: 'Username', value: clients.smtp.username, copyable: true },
  ];

  return (
    <div className="overflow-hidden rounded-xl border border-hairline bg-surface-primary">
      <div className="flex flex-col justify-between gap-3 border-b border-hairline px-5 py-4 sm:flex-row sm:items-center">
        <div>
          <h3 className="flex items-center gap-2 font-display text-sm font-semibold text-ink-strong">
            <Server className="h-4 w-4 text-accent" />
            <span>Active IMAP &amp; SMTP connection details</span>
          </h3>
          <p className="mt-0.5 text-xs text-ink-muted">
            Use these exact values to add <span className="font-mono text-ink">{email}</span> to a
            desktop or mobile mail app.
          </p>
        </div>
        <button
          type="button"
          onClick={copyAll}
          className="inline-flex shrink-0 items-center gap-1.5 self-start rounded-lg border border-hairline bg-surface-subtle px-3 py-1.5 text-xs font-medium text-ink transition-colors hover:bg-surface-hover sm:self-auto"
        >
          {copiedAll ? <Check className="h-3.5 w-3.5 text-ok" /> : <Copy className="h-3.5 w-3.5" />}
          <span>{copiedAll ? 'Summary copied' : 'Copy all specs'}</span>
        </button>
      </div>

      <div className="divide-y divide-subtle-line">
        <div className="grid grid-cols-1 divide-y divide-subtle-line sm:grid-cols-2 sm:divide-x sm:divide-y-0">
          <div className="flex items-center justify-between gap-3 px-5 py-3">
            <div className="min-w-0">
              <div className="text-[11px] font-medium uppercase tracking-wider text-ink-faint">
                Login username
              </div>
              <div className="mt-0.5 truncate font-mono text-sm font-medium text-ink-strong">
                {login}
              </div>
            </div>
            <CopyValue value={login} />
          </div>
          <div className="px-5 py-3">
            <div className="text-[11px] font-medium uppercase tracking-wider text-ink-faint">
              Password
            </div>
            <div className="mt-0.5 text-sm text-ink">{clients.passwordNote}</div>
          </div>
        </div>

        <div className="grid grid-cols-1 divide-y divide-subtle-line md:grid-cols-2 md:divide-x md:divide-y-0">
          <div className="p-4">
            <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-accent">
              Incoming — IMAP
            </p>
            <div className="divide-y divide-subtle-line">
              {imapRows.map((row) => (
                <Row key={row.label} row={row} />
              ))}
            </div>
            {clients.imap.starttls && (
              <p className="mt-3 text-[11px] text-ink-faint">
                Or, for apps that cannot use SSL/TLS: port{' '}
                <span className="font-mono text-ink-muted">{clients.imap.starttls.port}</span>,{' '}
                {clients.imap.starttls.security}
              </p>
            )}
          </div>
          <div className="p-4">
            <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-accent">
              Outgoing — SMTP
            </p>
            <div className="divide-y divide-subtle-line">
              {smtpRows.map((row) => (
                <Row key={row.label} row={row} />
              ))}
            </div>
            {clients.smtp.starttls && (
              <p className="mt-3 text-[11px] text-ink-faint">
                Or, for apps that cannot use SSL/TLS: port{' '}
                <span className="font-mono text-ink-muted">{clients.smtp.starttls.port}</span>,{' '}
                {clients.smtp.starttls.security}
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/** The device-by-device walkthrough, populated from the real config. */
function GuideSection({ email, clients }: { email: string; clients: MailClientConfig }) {
  const [active, setActive] = useState<GuideId>('outlook');
  const login = clients.imap.username;
  const domain = email.split('@')[1] || 'your domain';

  const imapRef = `${clients.imap.host}:${clients.imap.port}`;
  const smtpRef = `${clients.smtp.host}:${clients.smtp.port}`;

  const tabs: Array<{ id: GuideId; label: string; subtitle: string; icon: typeof Laptop }> = [
    { id: 'outlook', label: 'Microsoft Outlook', subtitle: 'Windows, Mac & New Outlook', icon: Mail },
    { id: 'apple', label: 'Apple Mail & iOS', subtitle: 'iPhone, iPad & macOS', icon: Smartphone },
    { id: 'thunderbird', label: 'Thunderbird', subtitle: 'Desktop IMAP/SMTP', icon: Laptop },
    { id: 'android', label: 'Android', subtitle: 'Gmail app & K-9 Mail', icon: Smartphone },
    { id: 'other', label: 'Other clients', subtitle: 'Spark, CRM & SMTP relay', icon: Terminal },
  ];

  const steps: Record<GuideId, GuideStep[]> = {
    outlook: [
      {
        title: 'Open account setup in Classic Outlook (Windows)',
        detail: `Go to File → Add Account. Enter ${email}, choose Advanced options, tick "Let me set up my account manually", and pick IMAP.`,
      },
      {
        title: 'Enter the incoming (IMAP) server',
        detail: `Server ${clients.imap.host}, port ${clients.imap.port}, encryption ${clients.imap.security}. Leave "logon using Secure Password Authentication (SPA)" unchecked.`,
      },
      {
        title: 'Enter the outgoing (SMTP) server',
        detail: `Server ${clients.smtp.host}, port ${clients.smtp.port}, encryption ${clients.smtp.security}. Tick "My outgoing server (SMTP) requires authentication", use the same logon as the incoming server.`,
      },
      {
        title: 'Log in and confirm',
        detail: `Enter your mailbox password and click Connect. Folders, read status, and Sent items then stay in sync across every device.`,
      },
      {
        title: 'New Outlook or Outlook for Mac',
        detail: `Settings (gear) → Accounts → Add account → enter ${email} → choose IMAP → expand "Show more" and paste the exact hosts, ports, and ${login} above.`,
      },
    ],
    apple: [
      {
        title: 'Start a new account on iPhone, iPad or Mac',
        detail: `On iOS: Settings → Mail → Accounts → Add Account → Other → Add Mail Account. On macOS: Mail → Settings (or Preferences) → Accounts → Add Account.`,
      },
      {
        title: 'Enter the account details',
        detail: `Name, your email ${email}, and your mailbox password. Choose "Manual" so the servers are not auto-discovered.`,
      },
      {
        title: 'Fill in both servers',
        detail: `Incoming: type IMAP, host ${clients.imap.host}, user ${login}, password your mailbox password. Outgoing: host ${clients.smtp.host}, user ${login} (iOS marks SMTP credentials "Optional" — they are required).`,
      },
      {
        title: 'Confirm the ports',
        detail: `In the account's Advanced settings: incoming port ${clients.imap.port} with SSL on; outgoing port ${clients.smtp.port} with SSL on.`,
      },
    ],
    thunderbird: [
      {
        title: 'Add the existing address',
        detail: `≡ menu → New Account → Existing Email Address. Enter your display name, ${email}, and your mailbox password.`,
      },
      {
        title: 'Configure manually',
        detail: 'Click "Configure manually" to skip auto-discovery and open the protocol table.',
      },
      {
        title: 'Set both protocols',
        detail: `Incoming: IMAP, hostname ${clients.imap.host}, port ${clients.imap.port}, security ${clients.imap.security}, authentication "Normal password", user ${login}. Outgoing: ${clients.smtp.host}, port ${clients.smtp.port}, security ${clients.smtp.security}, "Normal password", user ${login}.`,
      },
      {
        title: 'Re-test and finish',
        detail: 'Click "Re-test" so Thunderbird confirms the TLS handshake on both ports, then click Done.',
      },
    ],
    android: [
      {
        title: 'Gmail app — add an IMAP account',
        detail: `Open the Gmail app → tap your profile photo → Add another account → Other. Enter ${email} and choose "Manual setup → Personal (IMAP)".`,
      },
      {
        title: 'Incoming server',
        detail: `Username ${login}, your password. Server ${clients.imap.host}, port ${clients.imap.port}, security ${clients.imap.security}.`,
      },
      {
        title: 'Outgoing server',
        detail: `Server ${clients.smtp.host}, port ${clients.smtp.port}, security ${clients.smtp.security}. Keep "Require sign-in" enabled.`,
      },
      {
        title: 'K-9 Mail / Thunderbird for Android',
        detail: `Add account → manual configuration. Confirm IMAP ${imapRef} and SMTP ${smtpRef}, and map Sent / Drafts / Trash to the webmail's folder names.`,
      },
    ],
    other: [
      {
        title: 'Spark, Mailspring, eM Client, and similar',
        detail: `Choose "Manual IMAP/SMTP account". Email ${email}, username ${login}, IMAP ${imapRef} (${clients.imap.security}), SMTP ${smtpRef} (${clients.smtp.security}).`,
      },
      {
        title: 'CRM, helpdesk & automated SMTP relays',
        detail: `Outgoing SMTP host ${clients.smtp.host}, port ${clients.smtp.port} (${clients.smtp.security}), auth LOGIN/PLAIN, user ${login}, From ${email}. Keep SPF and DKIM aligned on ${domain}.`,
      },
      {
        title: 'Folder mapping',
        detail: 'If a client creates duplicate "Sent" or "Deleted" folders, map its special folders to Sent, Drafts, Archive, Junk, and Trash by name.',
      },
    ],
  };

  const quickCopy = [
    { label: 'Email address', value: email },
    { label: 'Username', value: login },
    { label: `IMAP (${clients.imap.port} · ${clients.imap.security})`, value: clients.imap.host },
    { label: `SMTP (${clients.smtp.port} · ${clients.smtp.security})`, value: clients.smtp.host },
  ];

  return (
    <div className="overflow-hidden rounded-xl border border-hairline bg-surface-primary">
      <div className="flex flex-col justify-between gap-2 border-b border-hairline px-5 py-4 sm:flex-row sm:items-center">
        <div>
          <h3 className="flex items-center gap-2 font-display text-sm font-semibold text-ink-strong">
            <Globe className="h-4 w-4 text-accent" />
            <span>Device &amp; client setup guides</span>
          </h3>
          <p className="mt-0.5 text-xs text-ink-muted">
            Pick your app for step-by-step login, filled in with your mailbox's servers.
          </p>
        </div>
      </div>

      {/* The client tabs. */}
      <div className="grid grid-cols-2 border-b border-hairline bg-surface-inset sm:grid-cols-5">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const isActive = active === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActive(tab.id)}
              className={cn(
                'border-b-2 px-3.5 py-3 text-left transition-colors',
                isActive
                  ? 'border-accent bg-surface-primary text-ink-strong'
                  : 'border-transparent text-ink-muted hover:bg-surface-primary/60 hover:text-ink',
              )}
            >
              <div className="flex items-center gap-1.5 text-xs font-semibold">
                <Icon className={cn('h-3.5 w-3.5 shrink-0', isActive && 'text-accent')} />
                <span className="truncate">{tab.label}</span>
              </div>
              <div className="mt-0.5 truncate text-[11px] text-ink-faint">{tab.subtitle}</div>
            </button>
          );
        })}
      </div>

      {/* The quick-copy strip for the active client. */}
      <div className="border-b border-hairline bg-surface-subtle/50 p-4">
        <div className="mb-2.5 text-xs font-semibold text-ink">
          Quick-copy values for {tabs.find((t) => t.id === active)?.label}
        </div>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          {quickCopy.map((item) => (
            <div
              key={item.label}
              className="flex items-center justify-between gap-2 rounded-lg border border-hairline bg-surface-primary px-3 py-2"
            >
              <div className="min-w-0">
                <div className="truncate text-[10px] font-medium uppercase tracking-wider text-ink-faint">
                  {item.label}
                </div>
                <div className="truncate font-mono text-xs text-ink-strong">{item.value}</div>
              </div>
              <CopyValue value={item.value} label="" />
            </div>
          ))}
        </div>
      </div>

      {/* The walkthrough. */}
      <div className="space-y-5 p-5 sm:p-6">
        <ol className="space-y-4">
          {steps[active].map((step, index) => (
            <li key={step.title} className="flex items-start gap-3.5">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-accent/25 bg-accent-subtle font-mono text-xs font-bold text-accent">
                {index + 1}
              </span>
              <div className="min-w-0 flex-1">
                <div className="text-sm font-semibold text-ink-strong">{step.title}</div>
                <p className="mt-1 text-xs leading-relaxed text-ink-muted sm:text-[13px]">
                  {step.detail}
                </p>
              </div>
            </li>
          ))}
        </ol>

        {/* The two things that actually fail in the field. */}
        <div className="grid grid-cols-1 gap-4 border-t border-hairline pt-4 md:grid-cols-2">
          <div className="space-y-1.5 rounded-lg border border-hairline bg-surface-inset p-3.5">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-ink">
              <AlertCircle className="h-3.5 w-3.5 text-accent" />
              <span>Sending stalls on port 587?</span>
            </div>
            <p className="text-xs leading-relaxed text-ink-muted">
              Some hotel, corporate, and mobile networks block port{' '}
              <span className="font-mono tabular-nums">587</span>. Point the outgoing server at
              port <span className="font-mono tabular-nums">465</span> with SSL/TLS instead — the
              message path is the same.
            </p>
          </div>
          <div className="space-y-1.5 rounded-lg border border-hairline bg-surface-inset p-3.5">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-ink">
              <ShieldCheck className="h-3.5 w-3.5 text-accent" />
              <span>If it says it cannot reach the server</span>
            </div>
            <p className="text-xs leading-relaxed text-ink-muted">
              Check that ports 993 and 465 (or 143 / 587 on the STARTTLS option) are open for your
              connection, and that the app logs in with the username{' '}
              <span className="font-mono">{login}</span> and your mailbox password.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

export function MailClientGuide({
  email,
  clients,
}: {
  email: string;
  clients: MailClientConfig;
}) {
  return (
    <div className="space-y-4">
      <SpecSection email={email} clients={clients} />
      <GuideSection email={email} clients={clients} />
    </div>
  );
}
