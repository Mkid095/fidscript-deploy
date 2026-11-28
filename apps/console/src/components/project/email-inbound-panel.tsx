'use client';

import { useState, useTransition } from 'react';
import { Plus, Trash2 } from 'lucide-react';

import { CopyButton } from '@/components/design/ui';
import type { EmailCatchAll, EmailDomain, EmailMailbox } from '@/lib/api/email';

import {
  createWebhookAction,
  deleteWebhookAction,
  setCatchAllAction,
} from '@/app/(project)/projects/[projectId]/email/actions';

import {
  CARD,
  DIVIDE,
  EMPTY,
  ERROR_BOX,
  INPUT,
  LABEL,
  MONO,
  SELECT,
  SUB,
  TITLE,
  BTN,
  BTN_GHOST,
  BTN_ICON,
  BTN_PRIMARY,
} from './email-design';

const EVENTS = [
  'message.received',
  'message.delivered',
  'message.bounced',
  'message.opened',
  'message.clicked',
];

/**
 * Where the mail goes when it arrives.
 *
 * The catch-all is the address nobody wrote to: where does that mail land?
 * And the webhooks are the places the mail's own story is told — received,
 * delivered, bounced.
 */
export function EmailInboundPanel({
  projectId,
  domains,
  mailboxes,
  webhooks,
  catchAll,
}: {
  projectId: string;
  domains: EmailDomain[];
  mailboxes: EmailMailbox[];
  webhooks: Array<{
    id: string;
    url: string;
    events: string[];
    isActive?: boolean;
  }>;
  catchAll: EmailCatchAll | null;
}) {
  const [url, setUrl] = useState('');
  const [events, setEvents] = useState<string[]>(['message.received']);
  const [domainId, setDomainId] = useState(domains[0]?.id ?? '');
  const [target, setTarget] = useState('mailbox');
  const [targetValue, setTargetValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const addWebhook = () => {
    setError(null);
    startTransition(async () => {
      const result = await createWebhookAction(projectId, url.trim(), events);
      if (result.error) setError(result.error);
      else {
        setUrl('');
        setEvents(['message.received']);
      }
    });
  };

  const removeWebhook = (id: string) => {
    setError(null);
    startTransition(async () => {
      const result = await deleteWebhookAction(projectId, id);
      if (result.error) setError(result.error);
    });
  };

  const setCatchAll = () => {
    setError(null);
    if (!domainId) return;
    startTransition(async () => {
      const result = await setCatchAllAction(projectId, domainId, {
        targetType: target as 'mailbox' | 'external' | 'webhook',
        ...(target === 'mailbox' ? { targetId: targetValue } : {}),
        ...(target === 'external' ? { targetAddress: targetValue } : {}),
        ...(target === 'webhook' ? { webhookUrl: targetValue } : {}),
      });
      if (result.error) setError(result.error);
    });
  };

  return (
    <section id="email-inbound" className="space-y-6">
      {domains.length > 0 ? (
        <div className={CARD}>
          <div className="border-b border-zinc-200 dark:border-zinc-800/80 px-6 py-4">
            <h2 className={TITLE}>The catch-all</h2>
            <p className={`mt-0.5 ${SUB}`}>
              The mail that arrives for an address nobody wrote to. It goes to
              one place — a mailbox, an address of your own, or a webhook.
            </p>
          </div>

          <div className="space-y-4 p-6">
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className={LABEL} htmlFor="catchall-domain">
                  The domain
                </label>
                <select
                  id="catchall-domain"
                  value={domainId}
                  onChange={(event) => setDomainId(event.target.value)}
                  className={`${SELECT} ${MONO}`}
                >
                  {domains.map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {entry.domain}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className={LABEL} htmlFor="catchall-target">
                  Where it goes
                </label>
                <select
                  id="catchall-target"
                  value={target}
                  onChange={(event) => setTarget(event.target.value)}
                  className={`${SELECT}`}
                >
                  <option value="mailbox">A mailbox of this project</option>
                  <option value="external">An address of your own</option>
                  <option value="webhook">A webhook</option>
                </select>
              </div>
            </div>

            {target === 'mailbox' ? (
              <div>
                <label className={LABEL} htmlFor="catchall-value">
                  The mailbox
                </label>
                <select
                  id="catchall-value"
                  value={targetValue}
                  onChange={(event) => setTargetValue(event.target.value)}
                  className={`${SELECT} ${MONO}`}
                >
                  <option value="">Choose a mailbox…</option>
                  {mailboxes.map((mailbox) => (
                    <option key={mailbox.id} value={mailbox.id}>
                      {mailbox.localPart}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <div>
                <label
                  className={LABEL}
                  htmlFor="catchall-value"
                >
                  {target === 'external' ? 'The address' : 'The webhook URL'}
                </label>
                <input
                  id="catchall-value"
                  type={target === 'external' ? 'email' : 'url'}
                  value={targetValue}
                  onChange={(event) => setTargetValue(event.target.value)}
                  placeholder={
                    target === 'external'
                      ? 'you@example.com'
                      : 'https://hooks.example.com/…'
                  }
                  className={`${INPUT} ${MONO}`}
                />
              </div>
            )}

            <button
              type="button"
              onClick={setCatchAll}
              disabled={!domainId || !targetValue || pending}
              className={`${BTN} ${BTN_GHOST} px-3 py-1.5`}
            >
              {pending ? 'Setting…' : 'Set the catch-all'}
            </button>

            <p className={`mt-1 ${SUB}`}>
              {catchAll ? (
                <>
                  Currently sending unmatched mail to{' '}
                  <span className={`${MONO} text-zinc-900 dark:text-zinc-100`}>
                    {catchAllTarget(catchAll, mailboxes)}
                  </span>
                  .
                </>
              ) : (
                'No rule yet — unmatched mail is not delivered anywhere.'
              )}
            </p>
          </div>
        </div>
      ) : null}

      <div className={CARD}>
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-zinc-200 dark:border-zinc-800/80 px-6 py-4">
          <div>
            <h2 className={TITLE}>The webhooks</h2>
            <p className={`mt-0.5 ${SUB}`}>
              A webhook is told when mail arrives, when it is delivered, and when it
              bounces.
            </p>
          </div>
          <span className="text-xs font-mono tabular-nums text-zinc-500 dark:text-zinc-400">
            {webhooks.length} webhook{webhooks.length === 1 ? '' : 's'}
          </span>
        </div>

        {webhooks.length === 0 ? (
          <div className={EMPTY}>No webhooks yet.</div>
        ) : (
          <div className={DIVIDE}>
            {webhooks.map((webhook) => (
              <div
                key={webhook.id}
                className="flex items-center justify-between gap-4 px-6 py-3 text-xs"
              >
                <div className="min-w-0">
                  <div className={`truncate ${MONO} text-zinc-900 dark:text-zinc-100`}>
                    {webhook.url}
                  </div>
                  <div className={`mt-0.5 truncate ${MONO} ${SUB}`}>
                    {webhook.events.join(', ')}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {webhook.isActive === false ? (
                    <span className="font-medium text-zinc-500 dark:text-zinc-400">
                      paused
                    </span>
                  ) : (
                    <span className="font-medium text-emerald-600 dark:text-emerald-400">
                      on
                    </span>
                  )}
                  <CopyButton value={webhook.url} label="Copy" />
                  <button
                    type="button"
                    onClick={() => removeWebhook(webhook.id)}
                    className={BTN_ICON}
                    aria-label={`Remove webhook ${webhook.url}`}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        <div className="border-t border-zinc-200 dark:border-zinc-800/80 p-6">
          <div className="max-w-xl space-y-4">
            <div>
              <label className={LABEL} htmlFor="webhook-url">
                The webhook URL
              </label>
              <input
                id="webhook-url"
                type="url"
                value={url}
                onChange={(event) => setUrl(event.target.value)}
                placeholder="https://hooks.example.com/…"
                className={`${INPUT} ${MONO}`}
              />
            </div>

            <fieldset>
              <legend className={`${LABEL}`}>What it is told</legend>
              <div className="mt-1.5 flex flex-wrap gap-2">
                {EVENTS.map((event) => {
                  const on = events.includes(event);
                  return (
                    <button
                      key={event}
                      type="button"
                      onClick={() =>
                        setEvents(
                          on
                            ? events.filter((entry) => entry !== event)
                            : [...events, event],
                        )
                      }
                      className={`rounded-md border px-2.5 py-1 text-xs font-mono transition-colors ${
                        on
                          ? 'border-orange-500/50 bg-orange-500/10 text-orange-600 dark:text-orange-400'
                          : 'border-zinc-200 dark:border-zinc-800 text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100'
                      }`}
                    >
                      {event}
                    </button>
                  );
                })}
              </div>
            </fieldset>

            {error ? <div className={ERROR_BOX}>{error}</div> : null}

            <button
              type="button"
              onClick={addWebhook}
              disabled={!url.trim() || events.length === 0 || pending}
              className={`${BTN} ${BTN_PRIMARY} px-3 py-1.5`}
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Add the webhook</span>
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}

/**
 * What the catch-all sends to, said in the person's words.
 */
function catchAllTarget(
  rule: EmailCatchAll,
  mailboxes: EmailMailbox[],
): string {
  switch (rule.target.type) {
    case 'mailbox': {
      const mailbox = mailboxes.find(
        (entry) => entry.id === rule.target.mailboxId,
      );
      return mailbox ? mailbox.localPart : 'a mailbox of this project';
    }
    case 'external':
      return rule.target.address ?? 'an address of your own';
    case 'webhook':
      return rule.target.url ?? 'a webhook';
    default:
      return 'one place';
  }
}
