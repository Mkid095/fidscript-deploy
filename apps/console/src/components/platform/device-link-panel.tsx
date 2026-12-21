'use client';

import { useState, useTransition } from 'react';

import { Button } from '@/components/ui/button';
import { Badge, ErrorState } from '@/components/ui/feedback';
import type { DeviceLinkStatus } from '@/lib/api/platform';
import { approveDeviceLinkAction } from '@/app/(platform)/settings/actions';
import { ScopePicker } from '@/components/platform/scope-picker';

/**
 * The approval: sign in, choose the permission, done.
 *
 * There is no code to type — signing in as the account the terminal named
 * is the whole of the check, and the link is bound to that email. The
 * permission choice is the decision: all of it, or a specific set of
 * scopes. What the choice mints is a revocable key, delivered to the
 * waiting terminal exactly once; it is not shown here, and not shown a
 * second time anywhere.
 */
export function DeviceLinkPanel({
  link,
  linkKey,
  userEmail,
  scopes,
}: {
  link: DeviceLinkStatus;
  linkKey: string;
  userEmail: string;
  scopes: string[];
}) {
  const [pending, startTransition] = useTransition();
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [all, setAll] = useState(true);
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const emailMatches = link.email.toLowerCase() === userEmail.toLowerCase();
  const terminalDone = link.status === 'APPROVED' || link.status === 'REDEEMED';

  const approve = () => {
    setError(null);
    setNote(null);
    startTransition(async () => {
      const result = await approveDeviceLinkAction({ key: linkKey }, {
        ...(all ? {} : { scopes: Array.from(selected) }),
      });
      if (result.error) setError(result.error);
      else if (result.ok) setNote('Approved — the key is on its way to the terminal.');
    });
  };

  if (link.status === 'EXPIRED') {
    return (
      <ErrorState
        title="The link has expired"
        message="Fifteen minutes is the whole of its authority. Run fidscript login again on the terminal and follow the new link."
      />
    );
  }

  if (link.status === 'DENIED') {
    return (
      <div className="rounded-md border border-zinc-500/30 bg-zinc-500/5 p-4">
        <p className="text-sm font-medium text-zinc-700 dark:text-zinc-300">
          Denied. The terminal has been told — it will say the request was
          cancelled, and it can try again with a fresh link.
        </p>
      </div>
    );
  }

  if (terminalDone) {
    return (
      <div className="rounded-md border border-emerald-500/30 bg-emerald-500/5 p-4">
        <p className="text-sm font-medium text-emerald-700 dark:text-emerald-400">
          {link.status === 'REDEEMED'
            ? 'Delivered. The terminal has its key — nothing more to do here.'
            : 'Approved. The terminal is being handed its key as it checks in.'}
        </p>
        <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
          The key is revocable, like every key: it can be taken back from
          the keys list at any time.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Who is waiting. The link is bound to this email: signing in as
          any other account will not approve it. */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
            Waiting for <span className="font-mono text-xs">{link.email}</span>
          </p>
          <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
            {emailMatches
              ? 'This is your own terminal. Sign in is the credential — choose what it may reach, and approve.'
              : 'The link was opened for another account. Sign in as that account to approve it; this one will not.'}
          </p>
        </div>
        <Badge tone={emailMatches ? 'success' : 'warning'}>
          {emailMatches ? 'your terminal' : `for ${link.email}`}
        </Badge>
      </div>

      {/* The permission choice: all of it, or the specific scopes. */}
      {emailMatches ? (
        <div>
          <div className="mb-2 flex items-center gap-3 text-xs">
            <label className="flex cursor-pointer items-center gap-2 font-medium text-zinc-900 dark:text-zinc-100">
              <input
                type="radio"
                name="device-link-permission"
                checked={all}
                onChange={() => setAll(true)}
                className="accent-[var(--color-accent)]"
              />
              All permissions
            </label>
            <label className="flex cursor-pointer items-center gap-2 font-medium text-zinc-500 dark:text-zinc-400">
              <input
                type="radio"
                name="device-link-permission"
                checked={!all}
                onChange={() => setAll(false)}
                className="accent-[var(--color-accent)]"
              />
              Specific scopes
            </label>
          </div>

          {!all ? (
            <div className="mt-2">
              <ScopePicker
                available={scopes}
                selected={selected}
                onChange={(next) => setSelected(new Set(next))}
                hint="pick only what the terminal needs"
              />
              {selected.size === 0 ? (
                <p className="mt-2 text-xs font-medium text-amber-600 dark:text-amber-400">
                  Nothing selected means the key gets full access. Choose the
                  specific scopes to keep this one limited.
                </p>
              ) : null}
            </div>
          ) : (
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              The key reaches everything the account reaches. Leave it
              scoped when a terminal only needs a part of it.
            </p>
          )}
        </div>
      ) : null}

      {note ? (
        <p className="text-xs font-medium text-emerald-600 dark:text-emerald-400">{note}</p>
      ) : null}
      {error ? (
        <div className="rounded-md border border-rose-500/30 bg-rose-500/5 p-3">
          <ErrorState message={error} />
        </div>
      ) : null}

      {emailMatches && link.status === 'PENDING' ? (
        <Button variant="primary" onClick={approve} loading={pending}>
          Approve the terminal
        </Button>
      ) : null}
    </div>
  );
}
