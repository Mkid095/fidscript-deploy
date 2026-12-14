'use client';

import { useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { X } from 'lucide-react';

import { cn } from '@/components/mail/cn';
import type { MailContact } from '@/lib/mailbox/types';

interface RecipientInputProps {
  id?: string;
  label: string;
  /** Comma-separated, as the wire wants it. */
  value: string;
  onChange: (next: string) => void;
  /** The book the autocomplete draws from. */
  contacts: MailContact[];
  /** Addresses already seen, for the rest of the suggestions. */
  history: string[];
  placeholder?: string;
  autoFocus?: boolean;
}

function splitAddressList(raw: string): string[] {
  return raw
    .split(/[,;\n]/)
    .map((address) => address.trim())
    .filter(Boolean);
}

/**
 * A recipient field, the way the design keeps one: the committed
 * addresses are chips, the field at the end is what is being typed, and
 * the suggestions are the book's people and the addresses the mail has
 * already shown. Nothing is resolved into a name the server does not
 * carry — a chip is the address, exactly as it goes on the wire.
 */
export function RecipientInput({
  id,
  label,
  value,
  onChange,
  contacts,
  history,
  placeholder,
  autoFocus,
}: RecipientInputProps) {
  const [draft, setDraft] = useState('');
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const committed = splitAddressList(value);

  // The suggestions: the book first, then the seen addresses, each
  // deduped against what is already committed.
  const suggestions = useMemo(() => {
    const typed = draft.trim().toLowerCase();
    const taken = new Set(committed.map((address) => address.toLowerCase()));
    const people = contacts
      .filter(
        (contact) =>
          !taken.has(contact.email.toLowerCase()) &&
          (typed === '' ||
            contact.displayName.toLowerCase().includes(typed) ||
            contact.email.toLowerCase().includes(typed)),
      )
      .slice(0, 6)
      .map((contact) => ({
        address: contact.email,
        display: contact.displayName || contact.email,
      }));
    const seen = Array.from(new Set(history)).filter(
      (address) =>
        !taken.has(address.toLowerCase()) &&
        (typed === '' || address.toLowerCase().includes(typed)),
    );
    const rest = seen
      .filter(
        (address) =>
          !people.some((person) => person.address.toLowerCase() === address.toLowerCase()),
      )
      .slice(0, 4)
      .map((address) => ({ address, display: address }));
    return [...people, ...rest];
  }, [contacts, history, draft, committed]);

  function commit(address: string) {
    const trimmed = address.trim();
    if (!trimmed) return;
    onChange([...committed, trimmed].join(', '));
    setDraft('');
    setHighlight(0);
    inputRef.current?.focus();
  }

  function removeOne(index: number) {
    const next = committed.filter((_, i) => i !== index);
    onChange(next.join(', '));
  }

  function onKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Enter' || event.key === ',') {
      event.preventDefault();
      if (open && suggestions[highlight]) {
        commit(suggestions[highlight].address);
      } else if (draft.trim()) {
        commit(draft);
      }
      return;
    }
    if (event.key === 'Tab' && open && suggestions[highlight]) {
      event.preventDefault();
      commit(suggestions[highlight].address);
      return;
    }
    if (event.key === 'Backspace' && !draft && committed.length > 0) {
      removeOne(committed.length - 1);
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setOpen(true);
      setHighlight((current) => Math.min(current + 1, suggestions.length - 1));
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setHighlight((current) => Math.max(current - 1, 0));
    }
    if (event.key === 'Escape') {
      setOpen(false);
    }
  }

  const showList = open && (draft.trim() !== '' || suggestions.length > 0);

  return (
    <div className="relative">
      <div className="flex min-h-[38px] flex-wrap items-center gap-1.5 rounded-md border border-hairline bg-surface-primary px-2 py-1.5 focus-within:border-accent dark:bg-surface-primary">
        {committed.map((address, index) => (
          <span
            key={`${address}-${index}`}
            className="inline-flex max-w-[200px] items-center gap-1 rounded-md border border-hairline bg-surface-subtle/80 py-0.5 pl-2 pr-1 text-xs text-ink"
          >
            <span className="truncate">{address}</span>
            <button
              type="button"
              onClick={() => removeOne(index)}
              className="rounded p-0.5 text-ink-faint transition-colors hover:text-ink"
              aria-label={`Remove ${address}`}
            >
              <X className="h-3 w-3" />
            </button>
          </span>
        ))}
        <input
          ref={inputRef}
          id={id}
          type="text"
          value={draft}
          autoFocus={autoFocus}
          onChange={(e) => {
            setDraft(e.target.value);
            setOpen(true);
            setHighlight(0);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => {
            // A beat, so a suggestion click can land first.
            window.setTimeout(() => setOpen(false), 140);
            if (draft.trim()) {
              onChange([...committed, draft.trim()].join(', '));
              setDraft('');
            }
          }}
          onKeyDown={onKey}
          onPaste={(e) => {
            const text = e.clipboardData.getData('text');
            if (/[,;\n]/.test(text)) {
              e.preventDefault();
              splitAddressList(text).forEach((address) => commit(address));
            }
          }}
          placeholder={committed.length === 0 ? placeholder : undefined}
          aria-label={label}
          className="min-h-[30px] min-w-[120px] flex-1 bg-transparent text-[13px] text-ink-strong outline-none placeholder:text-ink-faint"
        />
      </div>

      {showList && suggestions.length > 0 && (
        <div className="absolute left-0 right-0 top-full z-30 mt-1 overflow-hidden rounded-lg border border-hairline bg-surface-primary shadow-lg dark:border-hairline">
          {suggestions.map((suggestion, index) => (
            <button
              key={suggestion.address}
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                commit(suggestion.address);
              }}
              onMouseEnter={() => setHighlight(index)}
              className={cn(
                'flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs transition-colors',
                index === highlight
                  ? 'bg-accent-subtle text-accent'
                  : 'text-ink hover:bg-surface-hover',
              )}
            >
              <span className="truncate font-medium">{suggestion.display}</span>
              {suggestion.display !== suggestion.address && (
                <span className="ml-auto shrink-0 font-mono text-[11px] text-ink-faint">
                  {suggestion.address}
                </span>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
