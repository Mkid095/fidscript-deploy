'use client';

import { useState, useTransition } from 'react';

import { Button } from '@/components/ui/button';
import { Badge, ErrorState } from '@/components/ui/feedback';
import { CopyButton } from '@/components/design/ui';
import { startDeviceLinkAction } from '@/app/(platform)/settings/actions';

/**
 * Connecting the CLI — the two ways in, one screen.
 *
 * The first is the website login: a terminal runs `fidscript login` and
 * picks "use website login"; this button opens the same link from the
 * dashboard side, so the two meet in the middle — sign in, choose the
 * permission (all of it, or the specific scopes), and the key lands on
 * the machine. The second is the plain one: a key minted in the panel
 * below, pasted back in the terminal with `fidscript login`.
 */
export function CliConnectCard() {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [link, setLink] = useState<{
    approvalUrl: string;
    email: string;
    expiresAt: string;
  } | null>(null);

  const start = () => {
    setError(null);
    startTransition(async () => {
      const result = await startDeviceLinkAction();
      if (result.error) {
        setError(result.error);
      } else {
        setLink({
          approvalUrl: result.approvalUrl!,
          email: result.email!,
          expiresAt: result.expiresAt!,
        });
      }
    });
  };

  return (
    <div className="rounded-md border border-zinc-200 bg-zinc-50 p-4 dark:border-zinc-800 dark:bg-zinc-950/40">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
            Connect your CLI
          </p>
          <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
            The terminal runs <code>fidscript login</code> and picks the way in — or
            start the link here and follow it yourself.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="secondary" size="sm" onClick={start} loading={pending}>
            Start a device link
          </Button>
        </div>
      </div>

      {link ? (
        <div className="mt-3 space-y-1.5 rounded-md border border-emerald-500/30 bg-emerald-500/5 p-3">
          <p className="text-xs font-medium text-emerald-700 dark:text-emerald-400">
            Waiting for <span className="font-mono">{link.email}</span> — sign in on
            the link, choose the permission, and the terminal receives its key.
          </p>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-zinc-500 dark:text-zinc-400">Approve it:</span>
            <CopyButton value={link.approvalUrl} label="Copy link" />
            <Badge tone="neutral">
              until {new Date(link.expiresAt).toLocaleTimeString()}
            </Badge>
          </div>
        </div>
      ) : null}
      {error ? (
        <div className="mt-3">
          <ErrorState message={error} />
        </div>
      ) : null}

      <p className="mt-3 text-xs text-zinc-500 dark:text-zinc-400">
        The other way: mint a key in the panel below, and in the terminal,{' '}
        <code>fidscript login</code> → <code>add a key</code> → paste it.
      </p>
    </div>
  );
}
