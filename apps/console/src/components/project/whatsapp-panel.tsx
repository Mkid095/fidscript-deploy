'use client';

import { useState, useTransition } from 'react';

import { Badge, EmptyState, ErrorState } from '@/components/ui/feedback';

import {
  connectWhatsappAction,
  disconnectWhatsappAction,
  provisionWhatsappIdentityAction,
} from '@/app/(project)/projects/[projectId]/whatsapp/actions';
import type { WhatsappState } from '@/lib/api/whatsapp';

/**
 * The project's WhatsApp.
 *
 * The messaging is the WhatsApp platform's — this is the project's door to
 * it. The key is held by the platform, encrypted, and is used for nothing
 * else.
 */
export function WhatsappPanel({
  projectId,
  state,
  consoleUrl,
}: {
  projectId: string;
  state: WhatsappState | null;
  consoleUrl: string | null;
}) {
  const [apiKey, setApiKey] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const connect = () => {
    setError(null);
    startTransition(async () => {
      const result = await connectWhatsappAction(projectId, apiKey.trim());
      if (result.error) setError(result.error);
      else setApiKey('');
    });
  };

  const disconnect = () => {
    setError(null);
    startTransition(async () => {
      const result = await disconnectWhatsappAction(projectId);
      if (result.error) setError(result.error);
    });
  };

  const provisionIdentity = () => {
    setError(null);
    startTransition(async () => {
      const result = await provisionWhatsappIdentityAction(projectId);
      if (result.error) setError(result.error);
    });
  };

  const inputClass =
    'w-full px-3 py-1.5 text-xs rounded-md border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 focus:outline-none focus:ring-2 focus:ring-orange-500/40';
  const ghostButton =
    'px-3.5 py-1.5 text-xs font-medium rounded-md border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 transition-colors disabled:opacity-40';

  if (!state || !state.connected) {
    return (
      <section className="p-6 rounded-lg border border-zinc-200 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/40">
        <div className="max-w-xl space-y-3">
          <p className="text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
            The messaging itself lives in the WhatsApp platform. It is
            created with the project — an instance of its own, waiting for
            pairing. When that attempt failed, this is the way back; the
            pasted key below is the other way, for a key that is not the
            platform&apos;s.
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={provisionIdentity}
              disabled={pending}
              className="px-4 py-2 text-xs font-medium rounded-md bg-orange-500 hover:bg-orange-600 disabled:opacity-40 text-white"
            >
              {pending ? 'Working…' : 'Create the project’s instance'}
            </button>
            {consoleUrl ? (
              <a
                href={consoleUrl}
                target="_blank"
                rel="noreferrer"
                className="text-xs font-medium text-orange-600 dark:text-orange-400 hover:underline"
              >
                The WhatsApp console
              </a>
            ) : null}
          </div>
          <div>
            <input
              type="password"
              placeholder="The key from your WhatsApp account"
              value={apiKey}
              onChange={(event) => setApiKey(event.target.value)}
              autoComplete="off"
              className={inputClass}
            />
            <p className="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400">
              It is kept by the platform, encrypted, and is used for nothing
              else.
            </p>
          </div>
          {state?.error ? <ErrorState message={state.error} /> : null}
          {error ? <ErrorState message={error} /> : null}
          <button
            type="button"
            onClick={connect}
            disabled={!apiKey.trim() || pending}
            className={ghostButton}
          >
            {pending ? 'Working…' : 'Connect it with a key instead'}
          </button>
        </div>
      </section>
    );
  }

  return (
    <div className="space-y-3">
      <section className="p-6 rounded-lg border border-zinc-200 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/40">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
              {state.instance ? state.instance.name : 'Connected'}
            </p>
            <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
              {state.instance
                ? `${state.instance.status}${state.instance.number ? ` · ${state.instance.number}` : ''}`
                : 'No instance has been chosen yet.'}
            </p>
          </div>
          <div className="flex items-center gap-3">
            <Badge tone={state.reachable ? 'success' : 'warning'}>
              {state.reachable ? 'connected' : 'not answering'}
            </Badge>
            {!state.instance ? (
              <button
                type="button"
                onClick={provisionIdentity}
                disabled={pending}
                className={ghostButton}
              >
                Create the project&apos;s instance
              </button>
            ) : null}
            <button
              type="button"
              onClick={disconnect}
              disabled={pending}
              className={ghostButton}
            >
              Disconnect
            </button>
          </div>
        </div>
        {state.error ? (
          <div className="mt-3">
            <ErrorState message={state.error} />
          </div>
        ) : null}
      </section>

      <section className="rounded-lg border border-zinc-200 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/40">
        {state.instances.length === 0 ? (
          <EmptyState
            title="No instances"
            body="The key sees no instances. Make one in the WhatsApp console, and it appears here."
          />
        ) : (
          <ul className="divide-y divide-zinc-200 dark:divide-zinc-800/80">
            {state.instances.map((entry) => (
              <li
                key={entry.name}
                className="flex items-center justify-between gap-3 px-4 py-3"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm text-zinc-900 dark:text-zinc-100">
                    {entry.name}
                  </p>
                  <p className="truncate text-xs text-zinc-500 dark:text-zinc-400">
                    {entry.number ?? 'no number yet'}
                  </p>
                </div>
                <Badge
                  tone={entry.status === 'connected' ? 'success' : 'warning'}
                >
                  {entry.status}
                </Badge>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
