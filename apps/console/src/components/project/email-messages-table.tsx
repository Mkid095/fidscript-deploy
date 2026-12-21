'use client';

import { useState } from 'react';

import type { EmailMessage } from '@/lib/api/email';

import {
  CARD,
  DIVIDE,
  EMPTY,
  MONO,
  SUB,
} from './email-design';

/**
 * The project's mail, both directions.
 *
 * Every message the platform knows about for this project — what came in
 * to its addresses and what went out from them — in one list with a
 * direction you can filter. The direction is read off the addresses, not
 * invented: an address on one of the project's own domains is "in"; mail
 * leaving one of them is "out".
 */
type Direction = 'all' | 'received' | 'sent';

function messageDirection(
  message: EmailMessage,
  localParts: string[],
  domains: string[],
): 'received' | 'sent' {
  const own = (address: string): boolean =>
    domains.some(
      (domain) =>
        address.toLowerCase().endsWith(`@${domain.toLowerCase()}`) &&
        (localParts.length === 0 ||
          localParts.some(
            (part) =>
              `${part.toLowerCase()}@${domain.toLowerCase()}` ===
              address.toLowerCase(),
          )),
    );

  const from = message.from.toLowerCase();
  const to = message.to.toLowerCase();
  const leavingOwn =
    localParts.length > 0 &&
    localParts.some(
      (part) => from.startsWith(`${part.toLowerCase()}@`),
    );
  const arrivingOwn = domains.length > 0 && own(to);

  // The platform records what it sent and what arrived; a message is "in"
  // when it landed on one of the project's addresses, "out" when it left
  // one of them.
  if (arrivingOwn) return 'received';
  if (leavingOwn) return 'sent';
  return 'received';
}

export function EmailMessagesTable({
  messages,
  localParts,
  domains,
}: {
  messages: EmailMessage[];
  /** The mailbox and alias local parts the project owns, e.g. `test`, `info`. */
  localParts: string[];
  domains: string[];
}) {
  const [direction, setDirection] = useState<Direction>('all');

  const rows =
    direction === 'all'
      ? messages
      : messages.filter(
          (message) =>
            messageDirection(message, localParts, domains) === direction,
        );

  return (
    <div className={CARD}>
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-zinc-200 px-6 py-4 dark:border-zinc-800/80">
        <div>
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            Messages
          </h2>
          <p className={`mt-0.5 ${SUB}`}>
            What has come in to this project&rsquo;s addresses, and what has
            gone out.
          </p>
        </div>

        <div className="flex items-center gap-1 rounded-lg border border-zinc-200 bg-zinc-100 p-0.5 dark:border-zinc-800 dark:bg-zinc-900">
          {(
            [
              { id: 'all', label: 'All' },
              { id: 'received', label: 'Received' },
              { id: 'sent', label: 'Sent' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setDirection(tab.id)}
              className={`whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                direction === tab.id
                  ? 'bg-white text-zinc-900 shadow-xs dark:bg-zinc-800 dark:text-zinc-100'
                  : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {rows.length === 0 ? (
        <div className={EMPTY}>
          {messages.length === 0
            ? 'No messages yet. Mail that arrives at, or leaves, this project shows up here.'
            : 'No messages match this direction.'}
        </div>
      ) : (
        <div className={DIVIDE}>
          {rows.map((message) => {
            const dir = messageDirection(message, localParts, domains);
            return (
              <div
                key={message.id}
                className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-6 py-3 text-xs"
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium text-zinc-900 dark:text-zinc-100">
                    {message.subject || '(no subject)'}
                  </p>
                  <p className={`truncate ${MONO} ${SUB}`}>
                    {message.from} → {message.to}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-3">
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-semibold tracking-wide uppercase ${
                      dir === 'received'
                        ? 'bg-sky-500/10 text-sky-600 dark:text-sky-400'
                        : 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                    }`}
                  >
                    {dir === 'received' ? 'In' : 'Out'}
                  </span>
                  <span
                    className={`font-mono tabular-nums text-[11px] ${
                      message.status.toUpperCase() === 'BOUNCED'
                        ? 'text-rose-600 dark:text-rose-400'
                        : SUB
                    }`}
                  >
                    {message.status}
                  </span>
                  <span className={`font-mono tabular-nums ${SUB}`}>
                    {new Date(message.createdAt).toLocaleString('en-US')}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
