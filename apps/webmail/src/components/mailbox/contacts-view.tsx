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
    <div className="scroll-area h-full overflow-y-auto bg-surface-app">
      <div className="mx-auto max-w-3xl space-y-6 p-5 sm:p-8">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-ink">
            Contacts
          </h1>
          <p className="mt-1 text-sm text-ink-muted">
            The address book for {email}, kept at Stalwart.
          </p>
        </div>

        {/* Search */}
        <div className="relative">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-faint" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by name, address, or organisation…"
            aria-label="Search contacts"
            className="min-h-[40px] w-full rounded-lg border border-hairline bg-surface-primary py-2 pl-10 pr-4 text-sm text-ink transition-colors placeholder:text-ink-faint focus:bg-surface-primary focus:outline-none focus:ring-2 focus:ring-accent dark:border-hairline dark:bg-surface-primary dark:text-ink"
          />
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-lg border border-danger/30 bg-bad-subtle px-3.5 py-2.5 text-xs font-medium text-bad dark:border-danger/30 dark:bg-bad-subtle dark:text-bad"
          >
            The address book did not come back: {error}
          </div>
        )}

        {loading ? (
          <p className="text-sm text-ink-faint">Loading…</p>
        ) : contacts.length === 0 ? (
          <div className="rounded-xl border border-dashed border-hairline bg-surface-primary/50 p-10 text-center dark:border-hairline dark:bg-surface-primary/40">
            <Users className="mx-auto mb-3 h-8 w-8 text-ink-muted dark:text-ink-muted" />
            <p className="font-display text-sm font-semibold text-ink">
              No contacts yet
            </p>
            <p className="mx-auto mt-1 max-w-xs text-xs text-ink-muted">
              The address book is empty. Cards you add on other clients with
              CardDAV appear here.
            </p>
          </div>
        ) : shown.length === 0 ? (
          <p className="py-8 text-center text-sm text-ink-muted">
            Nothing matches “{query}”.
          </p>
        ) : (
          <ul className="divide-y divide-subtle-line overflow-hidden rounded-xl border border-hairline bg-surface-primary dark:divide-subtle-line dark:border-hairline dark:bg-surface-primary">
            {shown.map((contact) => (
              <li key={contact.id} className="flex items-center gap-3 px-4 py-3">
                <SenderAvatar
                  email={contact.email}
                  initials={(contact.displayName[0] ?? '?').toUpperCase()}
                />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-ink">
                    {contact.displayName}
                    {contact.organization ? (
                      <span className="text-ink-faint"> · {contact.organization}</span>
                    ) : null}
                  </p>
                  <p className="truncate font-mono text-xs text-ink-muted">
                    {contact.email}
                  </p>
                </div>
                {onWriteTo ? (
                  <button
                    type="button"
                    onClick={() => onWriteTo(contact)}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-hairline bg-surface-primary px-3 py-1.5 text-xs font-medium text-ink transition-colors hover:bg-surface-subtle dark:border-hairline dark:bg-surface-primary dark:text-ink dark:hover:bg-surface-subtle"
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
