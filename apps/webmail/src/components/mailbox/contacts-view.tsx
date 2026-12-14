'use client';

import { useEffect, useMemo, useState } from 'react';
import { PenSquare, Search, Users } from 'lucide-react';

import { SenderAvatar } from './sender-avatar';

interface Contact {
  id: string;
  displayName: string;
  email: string;
  organization: string;
}

interface ContactsViewProps {
  email: string;
  /** Wired in-app: "write" opens the composer with the contact in To. */
  onWriteTo?: (contact: Contact) => void;
}

/**
 * The address book, as Stalwart keeps it for this account — searchable,
 * with a "write" that opens the composer in the app rather than leaving it.
 */
export function ContactsView({ email, onWriteTo }: ContactsViewProps) {
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');

  useEffect(() => {
    let cancelled = false;
    fetch('/api/contacts')
      .then((res) => res.json())
      .then((body: { contacts?: Contact[]; error?: string }) => {
        if (cancelled) return;
        if (body.error) setError(body.error);
        setContacts(body.contacts ?? []);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'The address book did not come back.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return contacts;
    return contacts.filter(
      (c) =>
        c.displayName.toLowerCase().includes(q) ||
        c.email.toLowerCase().includes(q) ||
        (c.organization ?? '').toLowerCase().includes(q),
    );
  }, [contacts, query]);

  return (
    <div className="scroll-area h-full overflow-y-auto bg-canvas">
      <div className="mx-auto max-w-3xl space-y-6 p-5 sm:p-8">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-text">
            Contacts
          </h1>
          <p className="mt-1 text-sm text-text-muted">
            The address book for {email}, kept at Stalwart.
          </p>
        </div>

        {/* Search */}
        <div className="relative">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-text-dim" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by name, address, or organisation…"
            aria-label="Search contacts"
            className="min-h-[40px] w-full rounded-lg border border-rail bg-white py-2 pl-10 pr-4 text-sm text-text transition-colors placeholder:text-text-dim focus:bg-white focus:outline-none focus:ring-2 focus:ring-accent dark:border-rail-light dark:bg-surface dark:text-text"
          />
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-lg border border-danger/30 bg-danger-soft px-3.5 py-2.5 text-xs font-medium text-danger dark:border-danger/30 dark:bg-danger-soft dark:text-danger"
          >
            The address book did not come back: {error}
          </div>
        )}

        {loading ? (
          <p className="text-sm text-text-dim">Loading…</p>
        ) : contacts.length === 0 ? (
          <div className="rounded-xl border border-dashed border-rail bg-surface/50 p-10 text-center dark:border-rail-light dark:bg-surface/40">
            <Users className="mx-auto mb-3 h-8 w-8 text-text-muted dark:text-text-muted" />
            <p className="font-display text-sm font-semibold text-text">
              No contacts yet
            </p>
            <p className="mx-auto mt-1 max-w-xs text-xs text-text-muted">
              The address book is empty. Cards you add on other clients with
              CardDAV appear here.
            </p>
          </div>
        ) : shown.length === 0 ? (
          <p className="py-8 text-center text-sm text-text-muted">
            Nothing matches “{query}”.
          </p>
        ) : (
          <ul className="divide-y divide-rail overflow-hidden rounded-xl border border-rail bg-white dark:divide-rail dark:border-rail dark:bg-surface">
            {shown.map((contact) => (
              <li key={contact.id} className="flex items-center gap-3 px-4 py-3">
                <SenderAvatar
                  email={contact.email}
                  initials={(contact.displayName[0] ?? '?').toUpperCase()}
                />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-text">
                    {contact.displayName}
                    {contact.organization ? (
                      <span className="text-text-dim"> · {contact.organization}</span>
                    ) : null}
                  </p>
                  <p className="truncate font-mono text-xs text-text-muted">
                    {contact.email}
                  </p>
                </div>
                {onWriteTo ? (
                  <button
                    type="button"
                    onClick={() => onWriteTo(contact)}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-rail bg-white px-3 py-1.5 text-xs font-medium text-text transition-colors hover:bg-surface-2 dark:border-rail-light dark:bg-surface dark:text-text dark:hover:bg-surface-2"
                  >
                    <PenSquare className="h-3.5 w-3.5" />
                    <span>Write</span>
                  </button>
                ) : (
                  <a
                    href={`mailto:${contact.email}`}
                    className="shrink-0 text-xs font-medium text-accent hover:underline dark:text-accent"
                  >
                    Write
                  </a>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
