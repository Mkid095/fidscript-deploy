import { NextResponse } from 'next/server';

import { requireMailbox } from '@/lib/auth/require';
import { listAddressBook } from '@/lib/stalwart/addressbook';

/**
 * The address book the account actually mails with: the senders of what
 * arrived and the recipients of what went out, derived from the mail
 * itself (the message store is the record — there is no separate book).
 *
 * The autocomplete in the composer and the top bar's people suggestions
 * draw from this: type a name or the start of an address and the people
 * already in the correspondence come up.
 *
 *   GET /api/addressbook
 */
export async function GET(request: Request) {
  const context = await requireMailbox(request);
  if (!context) {
    return NextResponse.json({ error: 'Sign in to your mailbox.' }, { status: 401 });
  }
  try {
    const addresses = await listAddressBook(context.cred);
    return NextResponse.json({ addresses });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 502 });
  }
}
