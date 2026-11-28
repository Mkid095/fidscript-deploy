'use client';

import type {
  EmailAlias,
  EmailAnalytics,
  EmailCatchAll,
  EmailDomain,
  EmailMailbox,
  EmailMessage,
  EmailStatus,
  EmailWebhook,
} from '@/lib/api/email';

import {
  EmailSetupCard,
  type EmailTabId,
  type SetupStep,
} from './email-setup-card';
import { EmailDomainsCard } from './email-domains-card';
import { EmailDnsCard } from './email-dns-card';
import { EmailVolumeCard } from './email-volume-card';
import { EmailMailboxesSection } from './email-mailboxes-section';
import { EmailAliasesSection } from './email-aliases-section';
import { EmailKeysSection } from './email-keys-section';
import { EmailSendForm } from './email-send-form';
import { EmailInboundPanel } from './email-inbound-panel';
import { EmailCollapsible } from './email-collapsible';
import { EmailMessagesTable } from './email-messages-table';

/**
 * The email workbench.
 *
 * One screen: the setup progress says what is left, and the sections hold
 * the work — the aliases and mailboxes, the deliverability and the volume,
 * the sending, the domains and their records, the inbound routing, and what
 * has happened. Every figure is the platform's own, read at the moment the
 * screen is painted.
 */
export function EmailWorkbench({
  projectId,
  status,
  domains,
  mailboxes,
  aliases,
  apiKeys,
  messages,
  analytics,
  webhooks,
  catchAll,
  canWriteDns,
  domainNames,
  senders,
}: {
  projectId: string;
  status: EmailStatus | null;
  domains: EmailDomain[];
  mailboxes: Array<EmailMailbox & { domain?: string }>;
  aliases: EmailAlias[];
  apiKeys: Array<{ id: string; name: string; createdAt: string }>;
  messages: EmailMessage[];
  analytics: EmailAnalytics | null;
  webhooks: EmailWebhook[];
  catchAll: EmailCatchAll | null;
  canWriteDns: boolean;
  domainNames: string[];
  senders: string[];
}) {
  const goTo = (tab: EmailTabId) => {
    document
      .getElementById(`email-${tab}`)
      ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const primary = domains[0] ?? null;
  const domainActive =
    primary !== null &&
    (primary.status === 'ACTIVE' ||
      (primary.mxVerified &&
        primary.spfVerified &&
        primary.dkimVerified &&
        primary.dmarcVerified));

  const steps: SetupStep[] = [
    {
      id: 'domain',
      label: 'Add a domain',
      done: domains.length > 0,
      go: 'domains',
    },
    {
      id: 'dns',
      label: 'Publish the DNS records',
      done: domainActive,
      go: 'domains',
    },
    {
      id: 'mailbox',
      label: 'Create a mailbox',
      done: mailboxes.length > 0,
      go: 'mailboxes',
    },
    {
      id: 'key',
      label: 'Create a sending key',
      done: apiKeys.length > 0,
      go: 'sending',
    },
    {
      id: 'test',
      label: 'Send a test message',
      done: messages.length > 0,
      go: 'activity',
    },
    {
      id: 'inbound',
      label: 'Route inbound mail',
      done: webhooks.length > 0 || catchAll !== null,
      go: 'inbound',
    },
  ];

  const aliasRows: Array<EmailAlias & { domain?: string }> = aliases.map(
    (alias) => ({
      ...alias,
      domain: domains.find((domain) => domain.id === alias.domainId)?.domain,
    }),
  );

  // The SMTP credentials the platform really publishes — nothing is filled
  // in with a number the platform has not served.
  const envLines = [
    status?.smtpHost ? `SMTP_HOST=${status.smtpHost}` : null,
    senders[0] ? `SMTP_USER=${senders[0]}` : null,
    status?.imapHost ? `IMAP_HOST=${status.imapHost}` : null,
    status?.jmapUrl ? `JMAP_URL=${status.jmapUrl}` : null,
  ].filter((line): line is string => line !== null);
  const env = envLines.length > 0 ? envLines.join('\n') : undefined;

  // What the project's addresses are, for the message direction: the
  // local parts it owns, on the domains it sends from.
  const localParts = [
    ...mailboxes.map((entry) => entry.localPart),
    ...aliases.map((entry) => entry.localPart),
  ];

  const setupComplete = steps.every((step) => step.done);

  // The secondary state on the collapsed headers.
  const dnsState = domainActive
    ? 'All records verified'
    : domains.length > 0
      ? 'Records need attention'
      : 'No domain yet';
  const inboundState =
    catchAll !== null || webhooks.length > 0
      ? 'Configured'
      : 'Unmatched mail is not delivered anywhere';

  return (
    <div className="space-y-6">
      {!setupComplete ? <EmailSetupCard steps={steps} onGo={goTo} /> : null}

      {/* The day-to-day: every mailbox the project has, and every alias. */}
      <div id="email-mailboxes" className="space-y-6">
        <EmailMailboxesSection
          projectId={projectId}
          mailboxes={mailboxes}
          domains={domainNames}
          aliases={aliasRows}
          messages={messages}
        />
        <div id="email-aliases">
          <EmailAliasesSection
            projectId={projectId}
            aliases={aliasRows}
            domains={domainNames}
            mailboxes={mailboxes}
          />
        </div>
      </div>

      {/* The mail itself: what has come in and gone out. */}
      <div id="email-activity" className="space-y-6">
        <EmailVolumeCard analytics={analytics} />
        <EmailMessagesTable
          messages={messages}
          localParts={localParts}
          domains={domainNames}
        />
      </div>

      {/* Sending on the project's behalf. */}
      <div id="email-sending" className="space-y-6">
        <EmailKeysSection projectId={projectId} keys={apiKeys} />
        <EmailSendForm projectId={projectId} senders={senders} env={env} />
      </div>

      {/* The things that matter now and then — folded away by default. */}
      <div id="email-domains" className="space-y-6">
        <EmailCollapsible
          title="Deliverability & DNS"
          hint="The records the mail depends on, as the public DNS says they are."
          right={
            <span className="text-xs font-mono tabular-nums text-zinc-500 dark:text-zinc-400">
              {dnsState}
            </span>
          }
        >
          <EmailDnsCard status={status} domains={domains} />
        </EmailCollapsible>

        <EmailCollapsible
          title="Mail domains"
          hint="The addresses the mail comes from and goes to. Each needs its four DNS records."
          right={
            <span className="text-xs font-mono tabular-nums text-zinc-500 dark:text-zinc-400">
              {domains.length} domain{domains.length === 1 ? '' : 's'}
            </span>
          }
        >
          <EmailDomainsCard
            projectId={projectId}
            domains={domains}
            status={status}
            canWriteDns={canWriteDns}
          />
        </EmailCollapsible>

        <div id="email-inbound">
          <EmailCollapsible
            title="Inbound routing"
            hint="Where unmatched mail goes — a mailbox, an address, or a webhook — and who is told when mail arrives."
            right={
              <span className="text-xs font-mono tabular-nums text-zinc-500 dark:text-zinc-400">
                {inboundState}
              </span>
            }
          >
            <EmailInboundPanel
              projectId={projectId}
              domains={domains}
              mailboxes={mailboxes}
              webhooks={webhooks}
              catchAll={catchAll}
            />
          </EmailCollapsible>
        </div>
      </div>
    </div>
  );
}
