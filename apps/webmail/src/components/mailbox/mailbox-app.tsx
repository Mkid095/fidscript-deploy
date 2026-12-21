'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { PenSquare } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';

import {
  MailboxApiError,
  createFolder,
  destroyFolder,
  getMessage,
  listAddressBook,
  listMailboxes,
  listMailboxColors,
  messageAction,
  queryMessages,
  renameFolder,
  saveDraft,
  sendMail,
  setMailboxColor,
} from '@/lib/mailbox/api';
import {
  findSystemMailbox,
  folderTitle,
  isTrashSlug,
  queryForSlug,
} from '@/lib/mailbox/folders';
import { formatFullTimestamp } from '@/lib/mailbox/format';
import { useToasts, ToastShelf } from '@/components/mail/toast';
import { EMPTY_ADVANCED_FILTER } from '@/lib/mailbox/types';
import type {
  AdvancedFilter,
  ComposeInitial,
  Identity,
  LiveState,
  Mailbox,
  MailContact,
  MessageDetail,
  MessageSummary,
  QuickFilter,
  WorkspacePage,
} from '@/lib/mailbox/types';

import { ComposeModal, type ComposePayload, type ComposeTarget } from './compose-modal';
import { DetailPane } from './detail-pane';
import { ListPane, type BulkAction } from './list-pane';
import { SettingsView } from './settings-view';
import { Sidebar } from './sidebar';
import { TopBar } from './topbar';

/**
 * The live poll's mailbox update is a no-op when nothing moved: same
 * folders, same names, same counts. Keeping the array's identity stable
 * is what stops the list from re-asking its window on every tick.
 */
function mailboxesUnchanged(prev: Mailbox[], next: Mailbox[]): boolean {
  if (prev.length !== next.length) return false;
  const byId = new Map(prev.map((box) => [box.id, box]));
  for (const box of next) {
    const old = byId.get(box.id);
    if (!old) return false;
    if (
      old.name !== box.name ||
      old.role !== box.role ||
      old.totalEmails !== box.totalEmails ||
      old.unreadEmails !== box.unreadEmails
    ) {
      return false;
    }
  }
  return true;
}

/**
 * The mailbox app: the reference design's three panes, talking to the
 * webmail's REST routes instead of its own store.
 *
 * The URL is the source of truth for two of the app's facts: which folder
 * (the /mail/[slug] segment) and which message is open (?m=). Everything
 * else — the list window, the quick filter, the search, the bulk
 * selection, the composer — lives here, and mirrors the reference App
 * one-to-one where the back end answers for it.
 */
export function MailboxApp({
  email,
  mailboxes: initialMailboxes,
  identities,
  folderSlug,
  initialMessageId,
}: {
  email: string;
  mailboxes: Mailbox[];
  identities: Identity[];
  folderSlug: string;
  /** The ?m= the server page read, for the first paint. */
  initialMessageId?: string | null;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  // The URL is the truth after navigation; the server's read of it
  // covers the first paint before the client answers.
  const selectedId = searchParams.get('m') ?? initialMessageId ?? null;

  // A server restart drops the visit's in-memory mailbox credential while the
  // 30-day cookie still says "signed in" — every mail call then answers 401
  // and the open tab would sit on a silently broken mailbox. The only honest
  // move is the sign-in screen, with the reason attached: bounce there once.
  const authLostBounced = useRef(false);
  const onAuthLostRef = useRef<(err: unknown) => void>(() => {});
  onAuthLostRef.current = (err: unknown) => {
    if (!(err instanceof MailboxApiError) || err.status !== 401) return;
    if (authLostBounced.current) return;
    authLostBounced.current = true;
    router.replace('/login?reason=reauth');
  };

  // The mailboxes: the server's answer, refreshed after every folder and
  // message change that moves the counts.
  const [mailboxes, setMailboxes] = useState<Mailbox[]>(initialMailboxes);
  useEffect(() => setMailboxes(initialMailboxes), [initialMailboxes]);

  // The app-side paint per folder (this Stalwart build's mailboxes take
  // no colour, so the webmail keeps the paint itself).
  const [colorFor, setColorFor] = useState<Record<string, string>>({});
  useEffect(() => {
    let cancelled = false;
    listMailboxColors()
      .then((res) => {
        if (cancelled) return;
        const next: Record<string, string> = {};
        for (const row of res.colors) next[row.mailboxId] = row.color;
        setColorFor(next);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  // The list window for the active folder + filter + search.
  const [rows, setRows] = useState<MessageSummary[]>([]);
  // The live poll's diff base: the window the app already knows, read
  // without re-arming the interval when the list grows or narrows.
  const rowsRef = useRef<MessageSummary[]>(rows);
  useEffect(() => {
    rowsRef.current = rows;
  }, [rows]);
  const [nextPosition, setNextPosition] = useState<number | null>(null);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);

  // The quick filter tabs, and the top bar's search (debounced before it
  // reaches the wire).
  const [quickFilter, setQuickFilter] = useState<QuickFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [search, setSearch] = useState('');

  // The search's advanced narrowing, and the address book it suggests
  // from. The narrowing applies to the loaded window; the scope is the
  // one knob that reaches the wire.
  const [advanced, setAdvanced] = useState<AdvancedFilter>(EMPTY_ADVANCED_FILTER);
  const [contacts, setContacts] = useState<MailContact[]>([]);

  // The refresh control's in-flight mark.
  const [refreshing, setRefreshing] = useState(false);

  // The live room's state, reported by the top bar's indicator: new mail
  // arrives on a background poll, not on a refresh the user makes.
  const [liveState, setLiveState] = useState<LiveState>('live');

  // The app's one notification channel: a quiet card, bottom-left.
  const { toasts, push, dismiss } = useToasts();

  // The detail pane's message.
  const [detail, setDetail] = useState<MessageDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  // The bulk bar's selection.
  const [checkedIds, setCheckedIds] = useState<string[]>([]);

  // The composer.
  const [composeOpen, setComposeOpen] = useState(false);
  const [composeInitial, setComposeInitial] = useState<ComposeInitial | null>(null);

  // The mobile rules: one pane at a time, the drawer closed.
  const [mobileShowDetail, setMobileShowDetail] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

  // A workspace page open in the viewport (settings)
  // — the mail panes step aside while it is up.
  const [activePage, setActivePage] = useState<WorkspacePage | null>(null);

  // The reading layout, the way the reference keeps it: "list" is the
  // two-pane reading room (a full-width list that swaps to a full-viewport
  // reader on selection) and "split" is the three-pane view. It persists
  // per browser, the way the design's profile does.
  const [readingMode, setReadingMode] = useState<'list' | 'split'>('list');

  // The preference is stored per browser. A mount-time effect (rather than a
  // lazy useState initializer) reconciles it: the page is SSR'd and the
  // client component hydrates, so an initializer value can be shadowed by the
  // server render. Reading it after mount always wins.
  useEffect(() => {
    const stored = window.localStorage.getItem('fidscript_mail_reading_mode');
    if (stored === 'split') setReadingMode('split');
  }, []);

  function changeReadingMode(mode: 'list' | 'split') {
    setReadingMode(mode);
    try {
      window.localStorage.setItem('fidscript_mail_reading_mode', mode);
    } catch {
      // storage blocked — the preference just won't stick
    }
  }

  // In "list" mode a selected message takes the whole reading room.
  const showDetailFullWidth = readingMode === 'list' && Boolean(selectedId);
  const showListPane = readingMode === 'split' || !selectedId;
  const showReaderPane = readingMode === 'split' || Boolean(selectedId);

  const query = useMemo(
    () => (advanced.scope === 'all' ? { mailbox: 'all' } : queryForSlug(mailboxes, folderSlug)),
    [mailboxes, folderSlug, advanced.scope],
  );
  // The wire's half of the query as a plain value: the live poll keys on
  // it, so a counts refresh (a new `mailboxes` object) does not re-arm it.
  const mailboxKey = query?.mailbox ?? null;

  // The address book, once: the people the account actually mails with,
  // derived from the mail itself (the senders of what arrived, the
  // recipients of what went out). The top bar's suggestions and the
  // composer's autocomplete draw from it.
  useEffect(() => {
    let cancelled = false;
    listAddressBook()
      .then((book) => {
        if (!cancelled) setContacts(book);
      })
      .catch(() => {
        // No mail yet — the autocomplete falls back to the fields' own history.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // The search catches up to the box, a beat behind.
  useEffect(() => {
    const timer = setTimeout(() => setSearch(searchQuery.trim()), 300);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  // A new folder is a new conversation: reset the filter, the search,
  // the bar, the panes, and any workspace page that was open.
  useEffect(() => {
    setQuickFilter('all');
    setCheckedIds([]);
    setMobileShowDetail(false);
    setSearchQuery('');
    setSearch('');
    setAdvanced(EMPTY_ADVANCED_FILTER);
    setActivePage(null);
  }, [folderSlug]);

  // The list window: one request per folder. The Stalwart build behind
  // this answers only the mailbox slice, so the quick filter, the search
  // and the starred view all narrow the window below, in the app.
  //
  // Keyed on the wire's value (the target mailbox as a string), not on the
  // `query` object: the live poll refreshes the mailbox counts every few
  // seconds, and a new array identity must not re-ask the whole window.
  // The list reloads only when the folder or the scope actually changes,
  // or on a manual refresh.
  const [refreshTick, setRefreshTick] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setRows([]);
    setNextPosition(null);
    setListError(null);
    setListLoading(true);

    if (!mailboxKey) {
      setListError('This account has no folder by that name.');
      setListLoading(false);
      return;
    }

    void (async () => {
      try {
        const result = await queryMessages({
          mailbox: mailboxKey,
          // The Starred view narrows the whole account client-side, so
          // it earns the wider window.
          limit: folderSlug === 'starred' ? 200 : 50,
        });
        if (cancelled) return;
        setRows(result.messages);
        setNextPosition(result.nextPosition);
      } catch (err) {
        if (cancelled) return;
        onAuthLostRef.current(err);
        setListError(err instanceof Error ? err.message : 'The list could not be loaded.');
      } finally {
        if (!cancelled) {
          setListLoading(false);
          setRefreshing(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [mailboxKey, folderSlug, refreshTick]);

  // ── The live room ───────────────────────────────────────────────────
  // Mail arrives without a refresh. This Stalwart build's event stream
  // delivers nothing, so the app keeps its own: a quiet poll re-asks the
  // open window and the folder counts while the tab is up. The top bar's
  // dot reports the poll's state; it does not toggle it — realtime is the
  // default, not a setting.
  useEffect(() => {
    if (!mailboxKey) return;
    const limit = folderSlug === 'starred' ? 200 : 50;
    const POLL_MS = 5_000;

    let timer: number | null = null;
    let busy = false;

    const tick = async () => {
      if (document.visibilityState === 'hidden') {
        setLiveState('paused');
        return;
      }
      if (busy) return;
      busy = true;
      try {
        const [res, boxes] = await Promise.all([
          queryMessages({ mailbox: mailboxKey, limit }),
          listMailboxes(),
        ]);
        // Arrivals: what the window now carries that the app did not.
        const known = new Set(rowsRef.current.map((row) => row.id));
        const fresh = res.messages.filter((msg) => !known.has(msg.id));
        if (fresh.length > 0) {
          setRows((prev) => {
            const have = new Set(prev.map((row) => row.id));
            const added = fresh.filter((msg) => !have.has(msg.id));
            return added.length > 0 ? [...added, ...prev] : prev;
          });
          // A toast, not a siren: someone else's mail, and only while the
          // room is the viewport. The user's own sends stay quiet.
          const own = email.toLowerCase();
          const otherMail = fresh.some(
            (msg) => (msg.from?.email ?? '').toLowerCase() !== own,
          );
          if (activePage === null && otherMail) {
            push('info', 'New mail', fresh[0].subject || '(no subject)');
          }
        }
        // Only replace the array when the counts actually moved; a
        // new identity every tick would re-key the whole app.
        setMailboxes((prev) =>
          mailboxesUnchanged(prev, boxes.mailboxes) ? prev : boxes.mailboxes,
        );
        setLiveState('live');
      } catch {
        // The server is unreachable for a moment; the next tick retries.
        setLiveState('offline');
      } finally {
        busy = false;
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void tick();
      } else {
        setLiveState('paused');
      }
    };

    document.addEventListener('visibilitychange', onVisibilityChange);
    void tick();
    timer = window.setInterval(() => {
      void tick();
    }, POLL_MS);

    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (timer !== null) window.clearInterval(timer);
    };
  }, [mailboxKey, folderSlug, activePage, email, push]);

  // The detail message, fetched for the ?m= value.
  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      setDetailError(null);
      return;
    }
    let cancelled = false;
    setDetail(null);
    setDetailError(null);
    setDetailLoading(true);
    getMessage(selectedId)
      .then((res) => {
        if (!cancelled) setDetail(res.message);
      })
      .catch((err) => {
        if (cancelled) return;
        onAuthLostRef.current(err);
        setDetailError(err instanceof Error ? err.message : 'The message could not be read.');
      })
      .finally(() => {
        if (!cancelled) setDetailLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedId]);

  // The window the list pane shows: the fetched slice, narrowed by the
  // quick filter, the search box, and — in the Starred view — the flag
  // itself. All of it is the app's, because the query engine only
  // answers the mailbox slice.
  const visibleRows = useMemo(() => {
    let list = rows;
    if (folderSlug === 'starred') list = list.filter((row) => row.flagged);
    if (quickFilter === 'unread') list = list.filter((row) => !row.seen);
    else if (quickFilter === 'starred') list = list.filter((row) => row.flagged);
    else if (quickFilter === 'files') list = list.filter((row) => row.hasAttachment);

    const q = search.toLowerCase();
    if (q) {
      list = list.filter((row) => {
        const haystack = [
          row.from?.name,
          row.from?.email,
          row.to.map((person) => person.email).join(' '),
          row.subject,
          row.preview,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();
        return haystack.includes(q);
      });
    }

    // The advanced narrowing: the fields the server does not answer,
    // applied to whatever the window carries.
    const fromQ = advanced.from.trim().toLowerCase();
    if (fromQ) {
      list = list.filter((row) =>
        [row.from?.name, row.from?.email]
          .filter(Boolean)
          .some((value) => value!.toLowerCase().includes(fromQ)),
      );
    }
    const subjectQ = advanced.subject.trim().toLowerCase();
    if (subjectQ) {
      list = list.filter((row) =>
        (row.subject || '').toLowerCase().includes(subjectQ),
      );
    }
    if (advanced.hasAttachment) {
      list = list.filter((row) => row.hasAttachment);
    }
    return list;
  }, [rows, folderSlug, quickFilter, search, advanced]);

  // ── URL writes ─────────────────────────────────────────────────────

  function openFolder(slug: string) {
    // Coming from a Workspace page? The folder owns the view again.
    setActivePage(null);
    router.push(`/mail/${slug}`);
  }

  function selectMessage(id: string | null) {
    router.replace(
      id ? `/mail/${folderSlug}?m=${encodeURIComponent(id)}` : `/mail/${folderSlug}`,
    );
    if (!id) setMobileShowDetail(false);
  }

  // ── The message actions ───────────────────────────────────────────

  async function markRead(ids: string[], read: boolean) {
    setRows((prev) =>
      prev.map((row) => (ids.includes(row.id) ? { ...row, seen: read } : row)),
    );
    setDetail((prev) =>
      prev && ids.includes(prev.id) ? { ...prev, seen: read } : prev,
    );
    try {
      await messageAction({ action: 'flags', ids, flags: { seen: read } });
      if (read) bumpUnread(ids);
    } catch (err) {
      setListError(err instanceof Error ? err.message : 'The change could not be saved.');
    }
  }

  function toggleStar(row: MessageSummary) {
    void markFlagged(row.id, !row.flagged);
  }

  async function markFlagged(id: string, flagged: boolean) {
    setRows((prev) =>
      prev.map((row) => (row.id === id ? { ...row, flagged } : row)),
    );
    setDetail((prev) => (prev && prev.id === id ? { ...prev, flagged } : prev));
    try {
      await messageAction({ action: 'flags', ids: [id], flags: { flagged } });
    } catch (err) {
      setListError(err instanceof Error ? err.message : 'The star could not be saved.');
    }
  }

  /** Opening an unread message reads it; the rail's count follows. */
  function openMessage(row: MessageSummary) {
    selectMessage(row.id);
    setMobileShowDetail(true);
    if (!row.seen) {
      void markRead([row.id], true);
    }
  }

  function bumpUnread(ids: string[]) {
    // The unread badge moves by the message's own mailbox.
    const hit = new Map<string, number>();
    for (const row of rows) {
      if (!ids.includes(row.id)) continue;
      for (const box of row.mailboxIds) {
        hit.set(box, (hit.get(box) ?? 0) + 1);
      }
    }
    setMailboxes((prev) =>
      prev.map((box) =>
        hit.has(box.id)
          ? { ...box, unreadEmails: Math.max(0, box.unreadEmails - (hit.get(box.id) ?? 0)) }
          : box,
      ),
    );
  }

  async function moveMessages(ids: string[], toMailbox: string) {
    try {
      await messageAction({ action: 'move', ids, toMailbox });
    } catch (err) {
      setListError(err instanceof Error ? err.message : 'The move could not be saved.');
      return;
    }
    dropRows(ids);
    refreshMailboxes();
    push('ok', 'Moved', `${ids.length} message${ids.length > 1 ? 's' : ''} moved.`);
  }

  async function destroyMessages(ids: string[]) {
    try {
      await messageAction({ action: 'destroy', ids });
    } catch (err) {
      setListError(err instanceof Error ? err.message : 'The delete could not be saved.');
      return;
    }
    dropRows(ids);
    refreshMailboxes();
    push('ok', 'Deleted', `${ids.length} message${ids.length > 1 ? 's' : ''} deleted.`);
  }

  function dropRows(ids: string[]) {
    const gone = new Set(ids);
    setRows((prev) => prev.filter((row) => !gone.has(row.id)));
    setCheckedIds((prev) => prev.filter((id) => !gone.has(id)));
    if (selectedId && gone.has(selectedId)) selectMessage(null);
  }

  function handleBulk(action: BulkAction, target?: string) {
    const ids = checkedIds;
    setCheckedIds([]);
    if (ids.length === 0) return;
    switch (action) {
      case 'mark_read':
        void markRead(ids, true);
        break;
      case 'mark_unread':
        void markRead(ids, false);
        break;
      case 'move_folder':
        if (target) void moveMessages(ids, target);
        break;
      case 'archive': {
        const archive = findSystemMailbox(mailboxes, 'archive')?.id;
        if (archive) void moveMessages(ids, archive);
        break;
      }
      case 'report_spam': {
        const spam = findSystemMailbox(mailboxes, 'spam')?.id;
        if (spam) {
          void moveMessages(ids, spam).then(() => {
            // The junk flag follows the move; the Spam folder's view is
            // the one that shows it. No training happens — nothing here
            // pretends it does.
            void messageAction({ action: 'flags', ids, flags: { junk: true } }).catch(
              () => {},
            );
          });
        }
        break;
      }
      case 'delete':
        if (isTrashSlug(mailboxes, folderSlug)) {
          void destroyMessages(ids);
        } else {
          const trash = findSystemMailbox(mailboxes, 'trash')?.id;
          if (trash) void moveMessages(ids, trash);
        }
        break;
    }
  }

  async function handleEmptyTrash() {
    const ids = rows.map((row) => row.id);
    if (ids.length > 0) {
      await destroyMessages(ids);
      // Whatever the window missed, the folder's total is the truth.
      setRows([]);
    }
    refreshMailboxes();
  }

  /** The one-message delete: to the trash, or gone, inside the trash. */
  function trashMessage(id: string) {
    if (isTrashSlug(mailboxes, folderSlug)) {
      void destroyMessages([id]);
    } else {
      const trash = findSystemMailbox(mailboxes, 'trash')?.id;
      if (trash) void moveMessages([id], trash);
    }
  }

  // ── The folders ───────────────────────────────────────────────────

  function refreshMailboxes() {
    void listMailboxes()
      .then((res) => setMailboxes(res.mailboxes))
      .catch(() => {
        // The counts will be wrong until the next visit; not worth an error.
      });
  }

  async function handleCreateFolder(name: string, color: string) {
    const res = await createFolder(name);
    // Paint the new folder; the paint is the app's, stored alongside.
    await setMailboxColor(res.id, color).catch((err) => console.error('Could not paint the new folder:', err));
    setColorFor((prev) => ({ ...prev, [res.id]: color }));
    refreshMailboxes();
  }

  async function handleRenameFolder(id: string, name: string) {
    await renameFolder(id, name);
    refreshMailboxes();
  }

  async function handleDestroyFolder(id: string) {
    await destroyFolder(id);
    // The folder goes, its paint goes with it.
    await setMailboxColor(id, null).catch(() => {});
    setColorFor((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    if (folderSlug === `id-${id}`) {
      selectMessage(null);
      router.push('/mail/inbox');
    }
    refreshMailboxes();
  }

  // The tail of the window: one more slice; the narrowing above
  // re-applies to whatever grows.
  async function loadOlder() {
    if (!query || nextPosition === null) return;
    try {
      const limit = folderSlug === 'starred' ? 200 : 50;
      const result = await queryMessages({
        mailbox: query.mailbox,
        limit,
        position: nextPosition,
      });
      // The appended slice must never repeat what the window already
      // carries: a short window or a race would otherwise print the same
      // messages twice.
      setRows((prev) => {
        const have = new Set(prev.map((row) => row.id));
        const added = result.messages.filter((msg) => !have.has(msg.id));
        return added.length > 0 ? [...prev, ...added] : prev;
      });
      setNextPosition(result.nextPosition);
    } catch (err) {
      setListError(
        err instanceof Error ? err.message : 'The older messages could not be loaded.',
      );
    }
  }

  /** The toolbar's refresh: the same window, re-asked. */
  function refresh() {
    setRefreshing(true);
    setListError(null);
    setRefreshTick((tick) => tick + 1);
  }

  // ── The composer ──────────────────────────────────────────────────

  function openCompose(initial: ComposeInitial | null) {
    setComposeInitial(initial);
    setComposeOpen(true);
  }

  async function handleComposeSubmit(
    payload: ComposePayload,
    target: ComposeTarget,
  ): Promise<{ draftId?: string; suppressed?: string[] }> {
    if (target === 'draft') {
      const res = await saveDraft({
        draftId: payload.draftId,
        to: payload.to,
        subject: payload.subject,
        text: payload.text,
        html: payload.html,
      });
      // The drafts view and the folder counts move underneath a save.
      if (folderSlug === 'drafts') {
        setRefreshTick((tick) => tick + 1);
      }
      refreshMailboxes();
      return { draftId: res.draftId };
    }

    const sent = await sendMail({
      to: payload.to,
      cc: payload.cc,
      bcc: payload.bcc,
      subject: payload.subject,
      text: payload.text,
      html: payload.html,
      identityId: payload.identityId,
      attachments: payload.attachments,
    });
    // The draft that was edited is now a sent message; retire it.
    if (payload.draftId) {
      await messageAction({ action: 'destroy', ids: [payload.draftId] }).catch(
        () => {},
      );
    }
    if (folderSlug === 'sent' || folderSlug === 'drafts') {
      setRefreshTick((tick) => tick + 1);
    }
    refreshMailboxes();
    // The send's own answer: what actually went out, and the addresses
    // the platform refused.
    return { suppressed: sent.suppressed };
  }

  // ── Compose prefills from the detail pane ────────────────────────

  function handleReply(message: MessageDetail, all: boolean) {
    const from = message.from;
    const who = from ? from.name?.trim() || from.email : 'someone';
    const stamp = formatFullTimestamp(message.receivedAt);
    openCompose({
      mode: 'reply',
      to: from?.email,
      cc: all ? message.cc.map((person) => person.email).join(', ') : undefined,
      subject: prefixOnce(message.subject, 'Re:'),
      text: `\n\n--- On ${stamp}, ${who} wrote:\n${message.text ?? message.preview}`,
    });
  }

  function handleForward(message: MessageDetail) {
    const from = message.from;
    const head = from
      ? `From: ${from.name?.trim() ? `${from.name} <${from.email}>` : from.email}`
      : '';
    openCompose({
      mode: 'forward',
      subject: prefixOnce(message.subject, 'Fwd:'),
      text: `\n\n---------- Forwarded message ---------\n${head}\nSubject: ${message.subject}\n\n${message.text ?? message.preview}`,
    });
  }

  function handleEditDraft(message: MessageDetail) {
    openCompose({
      mode: 'draft',
      draftId: message.id,
      to: message.to.map((person) => person.email).join(', '),
      cc: message.cc.map((person) => person.email).join(', '),
      subject: message.subject,
      text: message.text ?? '',
      attachments: message.parts
        .filter((part) => part.isAttachment)
        .map((part) => ({
          blobId: part.blobId,
          filename: part.name ?? 'attachment',
          contentType: part.type,
          size: part.size,
        })),
    });
  }

  // The folder's total, when the account's mailbox numbers say so: the
  // count the rail and the toolbar's "N of total" readout both trust.
  // Virtual views (Starred) and the all-mail scope have no single total.
  const total = useMemo(() => {
    if (advanced.scope === 'all') return null;
    const q = queryForSlug(mailboxes, folderSlug);
    if (!q || q.mailbox === 'all') return null;
    return mailboxes.find((box) => box.id === q.mailbox)?.totalEmails ?? 0;
  }, [mailboxes, folderSlug, advanced.scope]);

  // The account's archive mailbox, when the account has one — the
  // rail's row and the row's quick action both key off it.
  const canArchive = findSystemMailbox(mailboxes, 'archive') !== null;

  // Whether the search or the advanced narrowing is active at all.
  const advancedActive =
    advanced.from.trim() !== '' || advanced.subject.trim() !== '' || advanced.hasAttachment;

  // ── Prev / next through the folder's window ──────────────────────
  //
  // This Stalwart build carries no reply-to or thread fields, so the
  // reader walks the folder the way the list is: the message above, the
  // message below. No threads are invented.
  const selectedIdx = visibleRows.findIndex((row) => row.id === selectedId);

  function openNeighbour(delta: -1 | 1) {
    const nextIdx = selectedIdx + delta;
    if (nextIdx < 0 || nextIdx >= visibleRows.length) return;
    openMessage(visibleRows[nextIdx]);
  }

  // ── Keyboard shortcuts ────────────────────────────────────────────
  //
  // The list speaks keys while the composer is closed and no input has
  // focus: j/k move through the window (and open), x selects the open
  // row, s stars, r flips read, d trashes (the selection, if any),
  // c opens the composer, / reaches for the search, Escape clears the
  // selection.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (composeOpen || activePage) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;

      const idx = visibleRows.findIndex((row) => row.id === selectedId);
      const activeRow = idx >= 0 ? visibleRows[idx] : null;

      switch (event.key) {
        case 'j':
        case 'ArrowDown':
          event.preventDefault();
          if (idx < visibleRows.length - 1) openMessage(visibleRows[idx + 1]);
          else if (!activeRow && visibleRows.length > 0) openMessage(visibleRows[0]);
          break;
        case 'k':
        case 'ArrowUp':
          event.preventDefault();
          if (idx > 0) openMessage(visibleRows[idx - 1]);
          break;
        case 'x':
          if (!activeRow) break;
          setCheckedIds((prev) =>
            prev.includes(activeRow.id)
              ? prev.filter((id) => id !== activeRow.id)
              : [...prev, activeRow.id],
          );
          break;
        case 's':
          if (activeRow) void markFlagged(activeRow.id, !activeRow.flagged);
          break;
        case 'r':
          if (activeRow) void markRead([activeRow.id], !activeRow.seen);
          break;
        case 'd':
          if (checkedIds.length > 0) handleBulk('delete');
          else if (activeRow) trashMessage(activeRow.id);
          break;
        case 'c':
          openCompose(null);
          break;
        case '/':
          event.preventDefault();
          document.getElementById('mail-search-input')?.focus();
          break;
        case 'Escape':
          if (checkedIds.length > 0) setCheckedIds([]);
          break;
      }
    }

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    composeOpen,
    activePage,
    visibleRows,
    selectedId,
    checkedIds,
    openMessage,
    markFlagged,
    markRead,
    handleBulk,
    openCompose,
    trashMessage,
  ]);

  // ── The layout ────────────────────────────────────────────────────

  const trashActive = isTrashSlug(mailboxes, folderSlug);

  return (
    <div className="flex h-dvh w-full overflow-hidden bg-surface-app text-ink dark:bg-surface-app dark:text-ink">
      <Sidebar
        openMobile={mobileSidebarOpen}
        onCloseMobile={() => setMobileSidebarOpen(false)}
        activeFolder={folderSlug}
        onOpenFolder={openFolder}
        onOpenCompose={() => openCompose(null)}
        activePage={activePage}
        onOpenPage={setActivePage}
        mailboxes={mailboxes}
        colorFor={colorFor}
        onCreateFolder={handleCreateFolder}
        onRenameFolder={handleRenameFolder}
        onDestroyFolder={handleDestroyFolder}
      />

      <div className="flex h-full min-w-0 flex-1 flex-col overflow-hidden">
        <TopBar
          email={email}
          rows={visibleRows}
          contacts={contacts}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          advanced={advanced}
          onAdvancedChange={setAdvanced}
          onOpenMessage={(row) => openMessage(row)}
          onRefresh={refresh}
          refreshing={refreshing}
          liveState={liveState}
          onOpenMobileSidebar={() => setMobileSidebarOpen(true)}
        />

        <main className="flex min-h-0 flex-1 overflow-hidden">
          {activePage ? (
            <div className="h-full min-w-0 flex-1">
              <SettingsView email={email} />
            </div>
          ) : (
            <>
              {/* The reading room. "list" is two panes: a full-width list
                  that swaps to a full-viewport reader on selection (the
                  reference's default). "split" is the three-pane view.
                  On the phone the reader always takes the screen. */}
              {(() => {
                const inListMode = readingMode === 'list';
                const listClass = inListMode
                  ? selectedId
                    ? 'hidden'
                    : 'flex h-full min-w-0 flex-1 flex-col'
                  : `${
                      mobileShowDetail ? 'hidden lg:flex' : 'flex'
                    } h-full w-full shrink-0 flex-col lg:w-[430px] xl:w-[470px]`;
                const readerClass = inListMode
                  ? selectedId
                    ? 'flex h-full min-w-0 flex-1'
                    : 'hidden'
                  : `${mobileShowDetail ? 'flex' : 'hidden lg:flex'} h-full min-w-0 flex-1`;

                return (
                  <>
                    <div className={listClass}>
                      <ListPane
                        title={folderTitle(mailboxes, folderSlug)}
                        isTrash={trashActive}
                        showRecipient={folderSlug === 'sent' || folderSlug === 'drafts'}
                        rows={visibleRows}
                        loading={listLoading}
                        error={listError}
                        nextPosition={nextPosition}
                        onLoadOlder={() => {
                          void loadOlder();
                        }}
                        total={total}
                        quickFilter={quickFilter}
                        onQuickFilterChange={setQuickFilter}
                        hasSearch={search.length > 0 || advancedActive}
                        onClearSearch={() => {
                          setSearchQuery('');
                          setSearch('');
                          setAdvanced(EMPTY_ADVANCED_FILTER);
                        }}
                        selectedId={selectedId}
                        onSelect={openMessage}
                        onToggleStar={toggleStar}
                        onTrash={(row) => trashMessage(row.id)}
                        onToggleRead={(row) => void markRead([row.id], !row.seen)}
                        canArchive={canArchive}
                        onArchive={(row) => {
                          const archive = findSystemMailbox(mailboxes, 'archive')?.id;
                          if (archive) void moveMessages([row.id], archive);
                        }}
                        onBulk={handleBulk}
                        onMarkVisibleRead={() => {
                          const ids = visibleRows.map((row) => row.id);
                          if (ids.length > 0) void markRead(ids, true);
                        }}
                        onEmptyTrash={() => {
                          void handleEmptyTrash();
                        }}
                        onOpenCompose={() => openCompose(null)}
                        onRefresh={refresh}
                        refreshing={refreshing}
                        readingMode={readingMode}
                        onChangeReadingMode={changeReadingMode}
                        mailboxes={mailboxes}
                        checkedIds={checkedIds}
                        onCheckedIdsChange={setCheckedIds}
                      />
                    </div>

                    <div className={readerClass}>
                      <DetailPane
                        message={detail}
                        loading={detailLoading}
                        error={detailError}
                        folderKey={folderSlug}
                        mailboxes={mailboxes}
                        canArchive={canArchive}
                        onBackMobile={() => {
                          if (inListMode) selectMessage(null);
                          else setMobileShowDetail(false);
                        }}
                        showBackOnDesktop={inListMode}
              onPrev={() => openNeighbour(-1)}
              onNext={() => openNeighbour(1)}
              canPrev={selectedIdx > 0}
              canNext={selectedIdx < visibleRows.length - 1}
              positionInWindow={selectedIdx >= 0 ? selectedIdx + 1 : 0}
              windowSize={visibleRows.length}
              onToggleStar={(id) => {
                const row = rows.find((r) => r.id === id);
                if (row) void markFlagged(id, !row.flagged);
                else if (detail) void markFlagged(id, !detail.flagged);
              }}
              onToggleRead={(id) => {
                const row = rows.find((r) => r.id === id);
                const seen = row ? row.seen : detail?.seen ?? false;
                void markRead([id], !seen);
              }}
              onMove={(id, toMailbox) => {
                void moveMessages([id], toMailbox);
              }}
              onRestore={(id) => {
                const inbox = findSystemMailbox(mailboxes, 'inbox')?.id;
                if (inbox) void moveMessages([id], inbox);
              }}
              onDelete={(id) => {
                if (trashActive) void destroyMessages([id]);
                else {
                  const trash = findSystemMailbox(mailboxes, 'trash')?.id;
                  if (trash) void moveMessages([id], trash);
                }
              }}
              onArchive={(id) => {
                const archive = findSystemMailbox(mailboxes, 'archive')?.id;
                if (archive) void moveMessages([id], archive);
              }}
              onReportSpam={(id) => {
                const spam = findSystemMailbox(mailboxes, 'spam')?.id;
                if (!spam) return;
                void moveMessages([id], spam).then(() => {
                  void messageAction({ action: 'flags', ids: [id], flags: { junk: true } }).catch(
                    () => {},
                  );
                });
              }}
              onReply={(message) => handleReply(message, false)}
              onReplyAll={(message) => handleReply(message, true)}
              onForward={handleForward}
              onEditDraft={handleEditDraft}
                      />
                    </div>
                  </>
                );
              })()}
            </>
          )}
        </main>
      </div>

      {/* The phone's quick compose, while the list is up. */}
      {!mobileShowDetail && !composeOpen && !activePage && (
        <button
          type="button"
          onClick={() => openCompose(null)}
          className="fixed bottom-5 right-5 z-30 inline-flex min-h-[48px] items-center gap-2 rounded-xl bg-accent px-4 py-3 text-sm font-semibold text-white shadow-lg transition-colors hover:bg-accent-hover lg:hidden"
          aria-label="Compose new email"
        >
          <PenSquare className="h-4 w-4" />
          <span>Compose</span>
        </button>
      )}

      {composeOpen && (
        <ComposeModal
          key={composeInitial?.draftId ?? composeInitial?.mode ?? 'new'}
          identities={identities}
          initial={composeInitial}
          onClose={() => {
            setComposeOpen(false);
            setComposeInitial(null);
          }}
          onSubmit={handleComposeSubmit}
        />
      )}

      {/* The app's notifications, bottom-left, on their own. */}
      <ToastShelf toasts={toasts} onDismiss={dismiss} />
    </div>
  );
}

function prefixOnce(subject: string, prefix: string): string {
  const base = subject.trim() || 'Untitled';
  return base.startsWith(prefix) ? base : `${prefix} ${base}`;
}
