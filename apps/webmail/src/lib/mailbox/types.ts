/**
 * The mailbox client's shared types.
 *
 * The wire shapes come straight from the Stalwart layer (re-exported so a
 * screen has one import); the rest are the client's own state: which folder
 * or page is active, which message is open, the quick filter, and the
 * composer's payload.
 */

export type {
  Person,
  PartDescriptor,
  MessageSummary,
  MessageDetail,
  Mailbox,
  Identity,
} from '@/lib/stalwart/mail';

export type WorkspacePage = 'settings';

/** What the rail is showing: a folder, or one of the workspace pages
    that live inside the app instead of on their own route. */
export type ActiveNav =
  | { kind: 'folder'; folder: string }
  | { kind: 'page'; page: WorkspacePage };

export type QuickFilter = 'all' | 'unread' | 'starred' | 'files';

/**
 * The state of the app's live room: new mail arrives on a background
 * poll (this Stalwart build's event stream does not deliver), and the
 * top bar's indicator reports whether that poll is running.
 */
export type LiveState = 'live' | 'paused' | 'offline';

/** An address-book entry, as the app's own route answers it. */
export interface MailContact {
  id: string;
  displayName: string;
  email: string;
  organization: string;
}

/**
 * The derived address book: an address the account has actually mailed
 * with — a sender of what arrived, or a recipient of what went out.
 * Derived on demand from the mail itself; Stalwart's message store is
 * what "saves" it, so there is no separate book to keep in sync.
 */
export interface AddressBookEntry {
  email: string;
  /** The name the mail carried, when it carried one. */
  name: string | null;
  /** How often the address appeared in the scanned windows. */
  count: number;
  /** The newest contact, as an ISO date. */
  lastContacted: string;
}

/**
 * The search's advanced narrowing: the fields the server does not
 * answer itself, applied to the loaded window. "scope" is the one that
 * reaches the wire — "all" asks for the whole account, not just the
 * open folder.
 */
export interface AdvancedFilter {
  from: string;
  subject: string;
  hasAttachment: boolean;
  scope: 'folder' | 'all';
}

export const EMPTY_ADVANCED_FILTER: AdvancedFilter = {
  from: '',
  subject: '',
  hasAttachment: false,
  scope: 'folder',
};

/** What the composer opens with: nothing, a saved draft, or a reply/forward. */
export interface ComposeInitial {
  /** The JMAP email id being edited (drafts). */
  draftId?: string;
  mode?: 'new' | 'reply' | 'reply-all' | 'forward' | 'draft';
  to?: string;
  cc?: string;
  subject?: string;
  text?: string;
  /** An HTML body the composer should send alongside the text. */
  html?: string;
  /** A draft's existing attachments, keyed by blob. */
  attachments?: Array<{
    blobId: string;
    filename: string;
    contentType: string;
    size: number;
  }>;
}
