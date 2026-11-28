'use client';

import { useState, useTransition } from 'react';
import { Send } from 'lucide-react';

import { CopyButton } from '@/components/design/ui';

import {
  CARD,
  ERROR_BOX,
  INPUT,
  LABEL,
  MONO,
  SUB,
  TITLE,
  BTN,
  BTN_PRIMARY,
  P,
} from './email-design';

import { sendTestEmailAction } from '@/app/(project)/projects/[projectId]/email/actions';

/**
 * Sending a test.
 *
 * The point is not the message — it is that the platform's mail really
 * carries it.
 */
export function EmailSendForm({
  projectId,
  senders,
  env,
}: {
  projectId: string;
  senders: string[];
  /** The SMTP credentials the platform publishes, for the copy block. */
  env?: string;
}) {
  const [from, setFrom] = useState(senders[0] ?? '');
  const [to, setTo] = useState('');
  const [subject, setSubject] = useState('A test from FIDScript');
  const [text, setText] = useState(
    'This message was sent by the FIDScript console.',
  );
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [pending, startTransition] = useTransition();

  const send = () => {
    setError(null);
    setSent(false);
    startTransition(async () => {
      const result = await sendTestEmailAction(projectId, {
        from,
        to,
        subject,
        text,
      });
      if (result.error) setError(result.error);
      else setSent(true);
    });
  };

  if (senders.length === 0) {
    return (
      <section className={`${CARD} ${P}`}>
        <h2 className={TITLE}>Send a test email</h2>
        <p className={`mt-0.5 ${SUB}`}>
          There is no mailbox to send from yet. Make one, then send a test.
        </p>
      </section>
    );
  }

  return (
    <section className={`${CARD} ${P}`}>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className={TITLE}>Send a test email</h2>
          <p className={`mt-0.5 ${SUB}`}>
            A message through the platform&apos;s own sending, so somebody
            can see it works.
          </p>
        </div>
        {env ? <CopyButton value={env} label="Copy SMTP env" /> : null}
      </div>

      <div className="mt-4 max-w-xl space-y-3">
        <div>
          <label className={LABEL} htmlFor="test-from">
            From
          </label>
          <input
            id="test-from"
            type="email"
            value={from}
            onChange={(event) => setFrom(event.target.value)}
            className={`${INPUT} ${MONO}`}
          />
        </div>
        <div>
          <label className={LABEL} htmlFor="test-to">
            To
          </label>
          <input
            id="test-to"
            type="email"
            value={to}
            onChange={(event) => setTo(event.target.value)}
            placeholder="you@example.com"
            className={`${INPUT} ${MONO}`}
          />
        </div>
        <div>
          <label className={LABEL} htmlFor="test-subject">
            Subject
          </label>
          <input
            id="test-subject"
            type="text"
            value={subject}
            onChange={(event) => setSubject(event.target.value)}
            className={INPUT}
          />
        </div>
        <div>
          <label className={LABEL} htmlFor="test-text">
            Message
          </label>
          <textarea
            id="test-text"
            rows={2}
            value={text}
            onChange={(event) => setText(event.target.value)}
            className={`${INPUT} resize-y`}
          />
        </div>

        {error ? <div className={ERROR_BOX}>{error}</div> : null}
        {sent ? (
          <p className="text-xs font-medium text-emerald-600 dark:text-emerald-400">
            The message was handed to the platform.
          </p>
        ) : null}

        <button
          type="button"
          onClick={send}
          disabled={!from || !to || pending}
          className={`${BTN} ${BTN_PRIMARY} px-3 py-1.5`}
        >
          <Send className="h-3.5 w-3.5" />
          <span>{pending ? 'Sending…' : 'Send it'}</span>
        </button>
      </div>
    </section>
  );
}
