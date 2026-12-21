'use client';

import { useState, useTransition } from 'react';

import { ErrorState } from '@/components/ui/feedback';
import { ConfirmDialog } from '@/components/ui/dialog';

import {
  connectDnsProviderAction,
  disconnectDnsProviderAction,
} from '@/app/(project)/projects/[projectId]/domains/actions';

/**
 * The account that holds the domain.
 *
 * Connecting it lets the platform write the DNS records itself — the
 * person never copies a record into a registrar by hand.
 *
 * The token is checked before it is kept: a token that cannot read the
 * zones is refused, so the connection never pretends to be able to do
 * something it cannot.
 */
export function DnsConnectionCard({
  projectId,
  connection,
}: {
  projectId: string;
  connection: {
    provider: string;
    email: string | null;
    lastVerifiedAt: string | null;
  } | null;
}) {
  const [token, setToken] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [confirming, setConfirming] = useState(false);

  const disconnect = () => {
    setError(null);
    setNotice(null);
    startTransition(async () => {
      const result = await disconnectDnsProviderAction(projectId);
      if (result.error) {
        setError(result.error);
        return;
      }
      setConfirming(false);
      setNotice('The DNS account was disconnected.');
    });
  };

  const connect = () => {
    setError(null);
    setNotice(null);
    startTransition(async () => {
      const result = await connectDnsProviderAction(projectId, token);
      if (result.error) {
        setError(result.error);
        return;
      }
      setToken('');
      setNotice(
        result.email
          ? `${result.email} is connected. The platform can write DNS for the domains in it.`
          : 'The account is connected. The platform can write DNS for the domains in it.',
      );
    });
  };

  if (connection) {
    return (
      <section className="p-6 rounded-lg border border-zinc-200 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/40 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            Your DNS account is connected
          </h2>
          <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400 tabular-nums">
            {connection.email ?? connection.provider} ·{' '}
            {connection.lastVerifiedAt
              ? `checked ${new Date(connection.lastVerifiedAt).toLocaleDateString('en-US')}`
              : 'not checked yet'}
          </p>
        </div>

        <div className="flex items-center gap-3">
          <span className="text-xs font-medium text-emerald-600 dark:text-emerald-400">
            Connected
          </span>
          <button
            type="button"
            onClick={() => setConfirming(true)}
            className="px-3.5 py-1.5 text-xs font-medium rounded-md border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:bg-zinc-50 dark:hover:bg-zinc-800 transition-colors"
          >
            Disconnect
          </button>
        </div>

        {error ? <ErrorState message={error} /> : null}
        {notice ? (
          <p className="w-full text-xs text-emerald-600 dark:text-emerald-400">
            {notice}
          </p>
        ) : null}
        <ConfirmDialog
          open={confirming}
          onClose={() => setConfirming(false)}
          onConfirm={disconnect}
          title="Disconnect the DNS account?"
          body="The token is thrown away with the connection. The domains stay — they are the project's, and the records that are already set stay set. Writing records automatically stops until an account is connected again."
          confirmLabel="Disconnect"
          pending={pending}
        />
      </section>
    );
  }

  return (
    <section className="p-6 rounded-lg border border-zinc-200 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/40 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            Your DNS account is not connected
          </h2>
          <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
            Connect Cloudflare so the platform can write CNAME and TXT
            records automatically.
          </p>
        </div>
        <span className="text-xs font-medium text-zinc-500">
          Not connected
        </span>
      </div>

      <div className="max-w-xl space-y-3">
        <ul className="space-y-1 text-xs text-zinc-500 dark:text-zinc-400">
          <li>
            · The token needs{' '}
            <strong className="font-medium text-zinc-700 dark:text-zinc-300">
              Zone:Read
            </strong>{' '}
            and{' '}
            <strong className="font-medium text-zinc-700 dark:text-zinc-300">
              DNS:Edit
            </strong>{' '}
            for the zone.
          </li>
          <li>
            · It is stored encrypted, and it is only used for this
            project&apos;s domains.
          </li>
          <li>
            ·{' '}
            <a
              href="https://dash.cloudflare.com/profile/api-tokens"
              target="_blank"
              rel="noreferrer"
              className="text-orange-600 dark:text-orange-400 hover:underline"
            >
              Make a token at Cloudflare
            </a>
            .
          </li>
        </ul>

        <input
          type="password"
          placeholder="Your Cloudflare API token"
          value={token}
          onChange={(event) => setToken(event.target.value)}
          autoComplete="off"
          className="w-full px-3 py-1.5 text-xs rounded-md border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 focus:outline-none focus:ring-2 focus:ring-orange-500/40"
        />

        {error ? <ErrorState message={error} /> : null}
        {notice ? (
          <p className="text-xs text-emerald-600 dark:text-emerald-400">
            {notice}
          </p>
        ) : null}

        <button
          type="button"
          disabled={!token.trim() || pending}
          onClick={connect}
          className="px-4 py-2 text-xs font-medium rounded-md bg-orange-500 hover:bg-orange-600 disabled:opacity-40 text-white"
        >
          {pending ? 'Connecting…' : 'Connect Cloudflare'}
        </button>
      </div>
    </section>
  );
}
