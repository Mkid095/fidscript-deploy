/**
 * The address book the account actually mails with, derived from the
 * mail itself: the senders of what arrived, the recipients of what went
 * out. Stalwart keeps the messages — that is the "saving" — so this is
 * derived on demand and never a second store that can drift out of sync.
 *
 * The scan is window-bounded (this Stalwart build answers the mailbox
 * slice, not a global address search), so the book covers the recent
 * correspondence — which is exactly what an autocomplete wants: the
 * people the account has been talking to.
 */
import type { AddressBookEntry } from '@/lib/mailbox/types';
import { listMailboxes, queryMessages, type Credential, type Person } from '@/lib/stalwart/mail';

/** How many recent messages to read from each side of the correspondence. */
const SCAN_LIMIT = 100;

export async function listAddressBook(cred: Credential): Promise<AddressBookEntry[]> {
  const boxes = await listMailboxes(cred).catch(() => []);
  const inbox = boxes.find((box) => box.role === 'inbox')?.id ?? null;
  const sent = boxes.find((box) => box.role === 'sent')?.id ?? null;

  // The two sides of the correspondence: who wrote in, who was written to.
  const [received, outgoing] = await Promise.all([
    inbox
      ? queryMessages(cred, inbox, { limit: SCAN_LIMIT }).then((res) => res.messages).catch(() => [])
      : [],
    sent
      ? queryMessages(cred, sent, { limit: SCAN_LIMIT }).then((res) => res.messages).catch(() => [])
      : [],
  ]);

  const own = cred.user.toLowerCase();
  const seen = new Map<string, AddressBookEntry>();

  function bump(person: Person | null | undefined, at: string) {
    const email = person?.email?.trim();
    if (!email) return;
    const key = email.toLowerCase();
    // The account's own address is not a suggestion: writing to oneself is
    // deliberate and always typed in full.
    if (key === own) return;
    let entry = seen.get(key);
    if (!entry) {
      entry = { email, name: null, count: 0, lastContacted: '' };
      seen.set(key, entry);
    }
    entry.count += 1;
    const name = person?.name?.trim();
    if (name && !entry.name) entry.name = name;
    if (at && at > entry.lastContacted) entry.lastContacted = at;
  }

  for (const message of received) {
    bump(message.from, message.receivedAt);
  }
  for (const message of outgoing) {
    for (const person of message.to) bump(person, message.receivedAt);
    for (const person of message.cc) bump(person, message.receivedAt);
  }

  // Most recently contacted first, then the ones seen most often.
  return [...seen.values()]
    .sort(
      (a, b) => b.lastContacted.localeCompare(a.lastContacted) || b.count - a.count,
    )
    .slice(0, 300);
}
