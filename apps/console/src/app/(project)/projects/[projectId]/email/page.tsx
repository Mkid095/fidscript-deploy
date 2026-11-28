import { redirect } from 'next/navigation';
import { Inbox } from 'lucide-react';

import { getProject } from '@/lib/api/project';
import { getDnsConnection } from '@/lib/api/domains';
import {
  getEmailAliases,
  getEmailAnalytics,
  getEmailApiKeys,
  getEmailCatchAll,
  getEmailDomains,
  getEmailMailboxes,
  getEmailMessages,
  getEmailStatus,
  getEmailWebhooks,
} from '@/lib/api/email';
import { EmailWorkbench } from '@/components/project/email-workbench';

export const metadata = { title: 'Email' };

/**
 * The project's email.
 *
 * The screen is a workbench: the setup progress says what is left, and the
 * sections hold the work — the aliases and mailboxes, the deliverability and
 * the volume, the sending, the domains and their records, the inbound
 * routing, and what has happened. Every figure is the platform's own, read
 * at the moment the screen is painted.
 */
export default async function ProjectEmailPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;

  const project = await getProject(projectId).catch(() => null);
  if (!project) redirect('/projects');

  const [
    status,
    domains,
    mailboxes,
    aliases,
    apiKeys,
    messages,
    analytics,
    connection,
    webhooks,
  ] = await Promise.all([
    getEmailStatus(project.id),
    getEmailDomains(project.id),
    getEmailMailboxes(project.id),
    getEmailAliases(project.id),
    getEmailApiKeys(project.id),
    getEmailMessages(project.id),
    getEmailAnalytics(project.id),
    getDnsConnection(project.id),
    getEmailWebhooks(project.id),
  ]);

  // The catch-all of the first domain — where unmatched mail lands, if
  // anywhere. The setup's "route inbound" step is real when it is set.
  const catchAll =
    domains.length > 0
      ? await getEmailCatchAll(project.id, domains[0].id)
      : null;

  const domainNames = domains.map((domain) => domain.domain);
  const senders = mailboxes
    .filter((mailbox) => mailbox.isActive)
    .map((mailbox) => {
      const domain = domains.find(
        (candidate) => candidate.id === mailbox.domainId,
      );
      return domain
        ? `${mailbox.localPart}@${domain.domain}`
        : mailbox.localPart;
    });

  const webmailUrl =
    process.env.NEXT_PUBLIC_WEBMAIL_URL ?? 'https://webmail.fidscript.com';

  const domainLive = domains.some(
    (domain) =>
      domain.status === 'ACTIVE' ||
      (domain.mxVerified &&
        domain.spfVerified &&
        domain.dkimVerified &&
        domain.dmarcVerified),
  );

  const emailState =
    domains.length === 0
      ? { label: 'No mail domain yet', tone: 'text-zinc-500 dark:text-zinc-400' }
      : domainLive
        ? {
            label: 'Live',
            tone: 'text-emerald-600 dark:text-emerald-400',
          }
        : {
            label: 'Setup needed',
            tone: 'text-amber-600 dark:text-amber-400',
          };

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-6 py-8 lg:px-10">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
            Email
          </h1>
          <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
            The mail of this project — every mailbox and alias, the messages
            that came in and went out, and how the sending stands.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <span
            className={`text-xs font-medium ${emailState.tone}`}
            aria-label={`Email state: ${emailState.label}`}
          >
            {emailState.label}
          </span>
          <a
            href={webmailUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border border-zinc-200 px-3.5 py-2 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50 dark:border-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-800"
          >
            <Inbox className="h-3.5 w-3.5 text-orange-500" />
            <span>Open webmail</span>
          </a>
        </div>
      </div>

      {/* The project's mail, at a glance */}
      <div className="grid grid-cols-2 border border-zinc-200 rounded-lg bg-white sm:grid-cols-4 divide-y divide-zinc-200 sm:divide-y-0 sm:divide-x dark:border-zinc-800/80 dark:bg-zinc-900/40 dark:divide-zinc-800/80">
        <div className="p-4">
          <div className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
            Mailboxes
          </div>
          <div className="mt-1 text-xl font-semibold font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
            {mailboxes.length}
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
            Aliases
          </div>
          <div className="mt-1 text-xl font-semibold font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
            {aliases.length}
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
            Messages
          </div>
          <div className="mt-1 text-xl font-semibold font-mono tabular-nums text-zinc-900 dark:text-zinc-100">
            {messages.length}
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
            Mail domain
          </div>
          <div
            className={`mt-1 truncate text-sm font-mono ${domainLive ? 'text-emerald-600 dark:text-emerald-400' : 'text-zinc-500 dark:text-zinc-400'}`}
          >
            {domains[0]?.domain ?? 'none yet'}
            {domainLive ? '' : ' · pending'}
          </div>
        </div>
      </div>

      <EmailWorkbench
        projectId={project.id}
        status={status}
        domains={domains}
        mailboxes={mailboxes.map((mailbox) => ({
          ...mailbox,
          domain:
            domains.find((candidate) => candidate.id === mailbox.domainId)
              ?.domain ?? '',
        }))}
        aliases={aliases}
        apiKeys={apiKeys}
        messages={messages}
        analytics={analytics}
        webhooks={webhooks}
        catchAll={catchAll}
        canWriteDns={connection !== null}
        domainNames={domainNames}
        senders={senders}
      />
    </div>
  );
}
