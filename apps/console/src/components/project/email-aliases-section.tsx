'use client';

import { useState, useTransition } from 'react';
import { Copy, ExternalLink, Inbox, Pencil, Plus, Trash2 } from 'lucide-react';

import { CopyButton } from '@/components/design/ui';
import { ConfirmDialog } from '@/components/ui/dialog';
import type { EmailAlias, EmailMailbox } from '@/lib/api/email';
import { aliasDestinations } from './email-alias-utils';

import {
  createAliasAction,
  deleteAliasAction,
  updateAliasTargetsAction,
} from '@/app/(project)/projects/[projectId]/email/actions';

import {
  CARD,
  DIVIDE,
  EMPTY,
  ERROR_BOX,
  INPUT,
  LABEL,
  MONO,
  OK_BOX,
  OK_TEXT,
  SELECT,
  SUB,
  TITLE,
  BTN,
  BTN_GHOST,
  BTN_ICON,
  BTN_PRIMARY,
} from './email-design';

/**
 * The aliases.
 *
 * An alias only forwards: it has no password and cannot be signed into — the
 * mail that arrives for it is routed to its destination. Removing an alias
 * removes the forwarding address, nothing more: the mailbox it points at is
 * untouched, and so is anything else. That is what the delete confirmation
 * says, because it is the one thing a person would fear.
 */
export function EmailAliasesSection({
  projectId,
  aliases,
  domains,
  mailboxes,
}: {
  projectId: string;
  aliases: Array<EmailAlias & { domain?: string }>;
  domains: string[];
  mailboxes: Array<EmailMailbox & { domain?: string }>;
}) {
  const [domain, setDomain] = useState(domains[0] ?? '');
  const [localPart, setLocalPart] = useState('');
  const [destination, setDestination] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{
    address: string;
    destination: string;
  } | null>(null);
  const [deleting, setDeleting] = useState<EmailAlias | null>(null);
  const [editing, setEditing] = useState<EmailAlias | null>(null);
  const [pending, startTransition] = useTransition();

  const webmailUrl =
    process.env.NEXT_PUBLIC_WEBMAIL_URL ?? 'https://webmail.fidscript.com';

  const mailboxAddressOf = (id: string) => {
    const target = mailboxes.find((entry) => entry.id === id);
    return target?.domain ? `${target.localPart}@${target.domain}` : target?.localPart;
  };

  const create = () => {
    setError(null);
    setCreated(null);
    startTransition(async () => {
      const result = await createAliasAction(projectId, {
        domain,
        localPart: localPart.trim(),
        destination: destination.trim(),
      });
      if (result.error) {
        setError(result.error);
      } else {
        setCreated({
          address: `${localPart.trim()}@${domain}`,
          destination: destination.trim(),
        });
        setLocalPart('');
        setDestination('');
      }
    });
  };

  const confirmDelete = () => {
    if (!deleting) return;
    startTransition(async () => {
      const result = await deleteAliasAction(projectId, deleting.id);
      if (result.error) setError(result.error);
      setDeleting(null);
    });
  };

  const saveForwarding = (alias: EmailAlias, newDestination: string) => {
    startTransition(async () => {
      const result = await updateAliasTargetsAction(projectId, alias.id, {
        targets: [{ type: 'external', address: newDestination }],
      });
      if (result.error) {
        setError(result.error);
      } else {
        setError(null);
        setEditing(null);
      }
    });
  };

  const canCreate = domains.length > 0;

  return (
    <section className={CARD}>
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-zinc-200 dark:border-zinc-800/80 px-6 py-4">
        <div>
          <h2 className={TITLE}>Aliases</h2>
          <p className={`mt-0.5 ${SUB}`}>
            An alias only forwards: it has no password and cannot be signed
            into — mail that arrives for it is routed to its destination. Use
            a <strong>mailbox</strong> when you need to sign in.
          </p>
        </div>
        <span className="text-xs font-mono tabular-nums text-zinc-500 dark:text-zinc-400">
          {aliases.length} alias{aliases.length === 1 ? '' : 'es'}
        </span>
      </div>

      {canCreate ? (
        <div className="border-b border-zinc-200 dark:border-zinc-800/80 p-6">
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-12 lg:items-end">
            <div className="lg:col-span-4">
              <label className={LABEL} htmlFor="alias-local">
                New alias address
              </label>
              <div className="flex items-center">
                <input
                  id="alias-local"
                  type="text"
                  value={localPart}
                  onChange={(event) => setLocalPart(event.target.value)}
                  placeholder="support"
                  className={`${INPUT} ${MONO} w-36 sm:w-44 rounded-l-md rounded-r-none border-r-0`}
                />
                <span className="px-2 py-2 text-xs font-mono border-y border-zinc-200 dark:border-zinc-800 bg-zinc-100 dark:bg-zinc-900 text-zinc-500">
                  @
                </span>
                <select
                  aria-label="Domain"
                  value={domain}
                  onChange={(event) => setDomain(event.target.value)}
                  className={`${SELECT} ${MONO} flex-1 min-w-0 rounded-none rounded-r-md`}
                >
                  {domains.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="lg:col-span-4">
              <label className={LABEL} htmlFor="alias-destination">
                Forward / inbox destination
              </label>
              <input
                id="alias-destination"
                type="email"
                value={destination}
                onChange={(event) => setDestination(event.target.value)}
                placeholder="you@example.com"
                className={`${INPUT} ${MONO}`}
              />
            </div>

            <div className="lg:col-span-4">
              <button
                type="button"
                onClick={create}
                disabled={!localPart.trim() || !destination.trim() || pending}
                className={`${BTN} ${BTN_PRIMARY} w-full`}
              >
                <Plus className="h-3.5 w-3.5" />
                <span>Create the alias</span>
              </button>
            </div>
          </div>

          {created ? (
            <div
              className={`${OK_BOX} mt-4 flex flex-wrap items-center justify-between gap-4`}
            >
              <div>
                <div className={`${OK_TEXT} text-xs`}>
                  Alias ready:{' '}
                  <span className={MONO}>{created.address}</span>
                </div>
                <div className={`mt-0.5 ${SUB} ${MONO}`}>
                  Routing mail to {created.destination}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <CopyButton value={created.address} label="Copy address" />
                <a
                  href={webmailUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={`${BTN} ${BTN_GHOST} px-3.5 py-1.5`}
                >
                  <Inbox className="h-3.5 w-3.5 text-orange-500" />
                  <span>Open webmail</span>
                  <ExternalLink className="h-3 w-3" />
                </a>
              </div>
            </div>
          ) : null}

          {error ? <div className={`${ERROR_BOX} mt-4`}>{error}</div> : null}
        </div>
      ) : (
        <div className="border-b border-zinc-200 dark:border-zinc-800/80 p-6">
          <p className={SUB}>
            Aliases are made on a mail domain. Add one below, and the form
            appears here.
          </p>
        </div>
      )}

      {aliases.length === 0 ? (
        <div className={EMPTY}>
          No aliases yet. Make one above to forward mail to an address of
          your own.
        </div>
      ) : (
        <div className={DIVIDE}>
          {aliases.map((alias) => {
            const full = alias.domain
              ? `${alias.localPart}@${alias.domain}`
              : alias.localPart;
            const destinations = aliasDestinations(alias, mailboxAddressOf);
            return (
              <div
                key={alias.id}
                className="flex flex-wrap items-center justify-between gap-4 px-6 py-3.5 text-xs"
              >
                <div className="min-w-0">
                  <div
                    className={`${MONO} font-semibold text-zinc-900 dark:text-zinc-100`}
                  >
                    {full}
                  </div>
                  <div className={`mt-0.5 ${MONO} ${SUB}`}>
                    Forwards to {destinations.join(', ') || '—'}
                  </div>
                </div>

                {editing === alias ? (
                  <ForwardingEditor
                    alias={alias}
                    mailboxes={mailboxes}
                    mailboxAddressOf={mailboxAddressOf}
                    busy={pending}
                    onCancel={() => setEditing(null)}
                    onSave={(value) => saveForwarding(alias, value)}
                  />
                ) : (
                  <div className="flex items-center gap-2.5 shrink-0">
                    <CopyButton value={full} label="Copy" />
                    <button
                      type="button"
                      onClick={() => setEditing(alias)}
                      className={`${BTN} ${BTN_GHOST} px-3 py-1`}
                    >
                      <Pencil className="h-3 w-3" />
                      <span>Edit</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeleting(alias)}
                      className={BTN_ICON}
                      aria-label={`Remove alias ${full}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/*
        Removing an alias removes the forwarding address. What it does not
        do — and what the confirmation names plainly — is touch the mailbox
        the alias points at, or any mail already there.
      */}
      <ConfirmDialog
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        onConfirm={confirmDelete}
        pending={pending}
        title="Remove the alias?"
        body={
          deleting
            ? `${
                deleting.domain
                  ? `${deleting.localPart}@${deleting.domain}`
                  : deleting.localPart
              } will stop forwarding. This removes the alias only — the mailbox it forwards to, and the mail already in it, are untouched.`
            : ''
        }
        confirmLabel="Remove the alias"
      />
    </section>
  );
}

/**
 * Repoint one alias's forwarding to an external address. A mailbox or webhook
 * target is a re-route into the project; the editor here is the plain
 * external case the create form collects.
 */
function ForwardingEditor({
  alias,
  mailboxes,
  mailboxAddressOf,
  busy,
  onCancel,
  onSave,
}: {
  alias: EmailAlias;
  mailboxes: Array<EmailMailbox & { domain?: string }>;
  mailboxAddressOf: (id: string) => string | undefined;
  busy: boolean;
  onCancel: () => void;
  onSave: (destination: string) => void;
}) {
  const [target, setTarget] = useState<'external' | 'mailbox'>('external');
  const [value, setValue] = useState(
    () => aliasDestinations(alias, mailboxAddressOf)[0] ?? '',
  );
  const [mailboxId, setMailboxId] = useState('');

  const canSave =
    target === 'mailbox' ? mailboxId !== '' : value.trim().length > 0;

  const commit = () => {
    if (target === 'mailbox') {
      const address = mailboxAddressOf(mailboxId) ?? '';
      onSave(address);
    } else {
      onSave(value.trim());
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-2 shrink-0">
      <select
        aria-label="Forwarding type"
        value={target}
        onChange={(event) => setTarget(event.target.value as 'external' | 'mailbox')}
        className={`${SELECT} ${MONO} w-24`}
      >
        <option value="external">External</option>
        <option value="mailbox">Mailbox</option>
      </select>
      {target === 'external' ? (
        <input
          type="email"
          value={value}
          onChange={(event) => setValue(event.target.value)}
          placeholder="you@example.com"
          className={`${INPUT} ${MONO} w-48`}
        />
      ) : (
        <select
          aria-label="Mailbox to forward to"
          value={mailboxId}
          onChange={(event) => setMailboxId(event.target.value)}
          className={`${SELECT} ${MONO} w-48`}
        >
          <option value="">Pick a mailbox…</option>
          {mailboxes.map((mailbox) => {
            const label = mailbox.domain
              ? `${mailbox.localPart}@${mailbox.domain}`
              : mailbox.localPart;
            return (
              <option key={mailbox.id} value={mailbox.id}>
                {label}
              </option>
            );
          })}
        </select>
      )}
      <button
        type="button"
        onClick={commit}
        disabled={!canSave || busy}
        className={`${BTN} ${BTN_GHOST} px-3 py-1.5`}
      >
        Save
      </button>
      <button
        type="button"
        onClick={onCancel}
        className={`${BTN} ${BTN_GHOST} px-3 py-1.5`}
      >
        Cancel
      </button>
    </div>
  );
}
