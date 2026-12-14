'use client';

import { useState } from 'react';
import {
  Archive,
  Check,
  Columns2,
  Folder,
  Inbox,
  List,
  Mail,
  MailOpen,
  MailWarning,
  MoreVertical,
  Paperclip,
  RotateCw,
  Square,
  Star,
  Trash2,
} from 'lucide-react';

import { TipButton, EmptyState } from '@/components/mail/primitives';
import { Button } from '@/components/mail/button';
import { cn } from '@/components/mail/cn';
import { SenderAvatar } from './sender-avatar';
import { moveDestinations } from '@/lib/mailbox/folders';
import { formatEmailTimestamp, initialsFor } from '@/lib/mailbox/format';
import type { Mailbox, MessageSummary, QuickFilter } from '@/lib/mailbox/types';

export type BulkAction =
  | 'mark_read'
  | 'mark_unread'
  | 'move_folder'
  | 'delete'
  | 'archive'
  | 'report_spam';

interface ListPaneProps {
  title: string;
  isTrash: boolean;
  /** Sent/drafts views name the recipient instead of the sender. */
  showRecipient: boolean;
  rows: MessageSummary[];
  loading: boolean;
  error: string | null;
  nextPosition: number | null;
  onLoadOlder: () => void;
  /** The folder's total, when the account's mailbox numbers say so. */
  total: number | null;
  quickFilter: QuickFilter;
  onQuickFilterChange: (filter: QuickFilter) => void;
  hasSearch: boolean;
  onClearSearch: () => void;
  selectedId: string | null;
  onSelect: (row: MessageSummary) => void;
  onToggleStar: (row: MessageSummary) => void;
  /** The row's contextual delete: to the trash, or gone, in the trash. */
  onTrash: (row: MessageSummary) => void;
  /** The row's contextual read/unread flip. */
  onToggleRead: (row: MessageSummary) => void;
  /** Archive, when the account has an archive mailbox. */
  canArchive: boolean;
  onArchive: (row: MessageSummary) => void;
  onBulk: (action: BulkAction, target?: string) => void;
  /** The "more" menu's sweep: every message in the window, not just the selection. */
  onMarkVisibleRead: () => void;
  onEmptyTrash: () => void;
  onOpenCompose: () => void;
  onRefresh: () => void;
  refreshing: boolean;
  /** The reading layout: a two-pane list that swaps to a full reader, or the three-pane split. */
  readingMode: 'list' | 'split';
  onChangeReadingMode: (mode: 'list' | 'split') => void;
  mailboxes: Mailbox[];
  checkedIds: string[];
  onCheckedIdsChange: (ids: string[]) => void;
}

/**
 * The middle pane: the toolbar, the quick-filter strip, the message
 * window, and the tail.
 *
 * The reference design's inbox: the toolbar carries the selection, the
 * refresh, and the more menu — and stands aside for the bulk bar when
 * something is selected. Rows are compact and consistent: the checkbox,
 * the star, the face, the words, and the time, which earns its quick
 * actions on hover. Selection and the filters live in the app (they
 * move the URL and the list); this pane owns which of the window is
 * checked.
 */
export function ListPane({
  title,
  isTrash,
  showRecipient,
  rows,
  loading,
  error,
  nextPosition,
  onLoadOlder,
  total,
  quickFilter,
  onQuickFilterChange,
  hasSearch,
  onClearSearch,
  selectedId,
  onSelect,
  onToggleStar,
  onTrash,
  onToggleRead,
  canArchive,
  onArchive,
  onBulk,
  onMarkVisibleRead,
  onEmptyTrash,
  onOpenCompose,
  onRefresh,
  refreshing,
  readingMode,
  onChangeReadingMode,
  mailboxes,
  checkedIds,
  onCheckedIdsChange,
}: ListPaneProps) {
  const [presetsOpen, setPresetsOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [moveDropdownOpen, setMoveDropdownOpen] = useState(false);

  const allChecked = rows.length > 0 && checkedIds.length === rows.length;

  function toggleSelectAll() {
    onCheckedIdsChange(allChecked ? [] : rows.map((row) => row.id));
  }

  function applyPreset(preset: 'all' | 'unread' | 'starred' | 'none') {
    const next =
      preset === 'all'
        ? rows.map((row) => row.id)
        : preset === 'unread'
          ? rows.filter((row) => !row.seen).map((row) => row.id)
          : preset === 'starred'
            ? rows.filter((row) => row.flagged).map((row) => row.id)
            : [];
    onCheckedIdsChange(next);
    setPresetsOpen(false);
  }

  function runBulk(action: BulkAction, target?: string) {
    if (checkedIds.length === 0) return;
    onBulk(action, target);
    setMoveDropdownOpen(false);
    setMoreOpen(false);
  }

  const filterTabs: Array<{ id: QuickFilter; label: string }> = [
    { id: 'all', label: 'All' },
    { id: 'unread', label: 'Unread' },
    { id: 'starred', label: 'Starred' },
    { id: 'files', label: 'Files' },
  ];

  const destinations = moveDestinations(mailboxes);

  return (
    <section
      aria-label={`${title} email list`}
      className="flex h-full flex-col border-r border-hairline bg-surface-primary dark:border-hairline dark:bg-surface-primary"
    >
      {/* The toolbar: the selection, the refresh, the more menu, the
          count — or the bulk bar, while something is selected. */}
      <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-subtle-line px-3">
        {checkedIds.length > 0 ? (
          <div className="flex min-w-0 flex-1 items-center gap-1">
            <button
              type="button"
              onClick={toggleSelectAll}
              className="icon-btn h-7 w-7 text-accent!"
              aria-label="Deselect all"
              data-tip="Deselect"
            >
              <Square className="h-4 w-4" />
            </button>
            <span className="min-w-0 truncate text-xs font-semibold text-accent">
              {checkedIds.length} selected
            </span>

            <div className="ml-1 flex min-w-0 items-center gap-0.5 overflow-x-auto">
              {canArchive && (
                <TipButton tip="Archive" tipBelow onClick={() => runBulk('archive')}>
                  <Archive className="h-4 w-4" />
                </TipButton>
              )}
              <TipButton tip="Report spam" tipBelow onClick={() => runBulk('report_spam')}>
                <MailWarning className="h-4 w-4" />
              </TipButton>
              <TipButton
                tip={isTrash ? 'Delete forever' : 'Move to Trash'}
                tipBelow
                onClick={() => runBulk('delete')}
              >
                <Trash2 className="h-4 w-4" />
              </TipButton>
              <span className="mx-0.5 h-4 w-px shrink-0 bg-hairline" aria-hidden />
              <TipButton tip="Mark as read" tipBelow onClick={() => runBulk('mark_read')}>
                <MailOpen className="h-4 w-4" />
              </TipButton>
              <TipButton tip="Mark as unread" tipBelow onClick={() => runBulk('mark_unread')}>
                <Mail className="h-4 w-4" />
              </TipButton>

              <div className="relative">
                <TipButton
                  tip="Move to folder"
                  tipBelow
                  active={moveDropdownOpen}
                  onClick={() => setMoveDropdownOpen((open) => !open)}
                >
                  <Folder className="h-4 w-4" />
                </TipButton>
                {moveDropdownOpen && (
                  <div className="absolute left-0 top-full z-30 mt-1 w-44 rounded-lg border border-hairline bg-surface-primary py-1 shadow-lg dark:border-hairline">
                    {destinations.map((dest) => (
                      <button
                        key={dest.id}
                        type="button"
                        onClick={() => runBulk('move_folder', dest.id)}
                        className="w-full truncate px-3 py-1.5 text-left text-xs text-ink transition-colors hover:bg-surface-hover"
                      >
                        {dest.name}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        ) : (
          <>
            <div className="flex items-center gap-1">
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setPresetsOpen((open) => !open)}
                  className={cn(
                    'icon-btn h-7 w-7',
                    allChecked && 'text-accent!',
                  )}
                  aria-label="Select all messages"
                  data-tip="Select all"
                >
                  {allChecked ? <Check className="h-4 w-4" /> : <Square className="h-4 w-4" />}
                </button>
                {presetsOpen && (
                  <div className="absolute left-0 top-full z-30 mt-1 w-40 rounded-lg border border-hairline bg-surface-primary py-1 shadow-lg dark:border-hairline">
                    {(
                      [
                        ['all', 'All messages'],
                        ['unread', 'Unread'],
                        ['starred', 'Starred'],
                        ['none', 'None'],
                      ] as const
                    ).map(([value, label]) => (
                      <button
                        key={value}
                        type="button"
                        onClick={() => applyPreset(value)}
                        className="w-full px-3 py-1.5 text-left text-xs text-ink transition-colors hover:bg-surface-hover"
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <TipButton tip="Refresh" onClick={onRefresh} disabled={refreshing}>
                <RotateCw className={cn('h-4 w-4', refreshing && 'animate-spin')} />
              </TipButton>

              <div className="relative">
                <TipButton
                  tip="More actions"
                  active={moreOpen}
                  onClick={() => setMoreOpen((open) => !open)}
                >
                  <MoreVertical className="h-4 w-4" />
                </TipButton>
                {moreOpen && (
                  <div className="absolute left-0 top-full z-30 mt-1 w-48 rounded-lg border border-hairline bg-surface-primary py-1 shadow-lg dark:border-hairline">
                    <button
                      type="button"
                      onClick={() => {
                        onMarkVisibleRead();
                        setMoreOpen(false);
                      }}
                      className="w-full px-3 py-1.5 text-left text-xs text-ink transition-colors hover:bg-surface-hover"
                    >
                      Mark all visible as read
                    </button>
                  </div>
                )}
              </div>

              <span className="ml-1 hidden min-w-0 truncate font-display text-sm font-bold text-ink-strong sm:block">
                {title}
              </span>
              {isTrash && rows.length > 0 && (
                <Button
                  variant="danger"
                  size="xs"
                  className="ml-1 shrink-0"
                  onClick={onEmptyTrash}
                >
                  Empty Trash
                </Button>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <span className="font-mono text-[11px] tabular-nums text-ink-faint">
                {total !== null
                  ? `${rows.length} of ${total}`
                  : `${rows.length} message${rows.length === 1 ? '' : 's'}`}
              </span>
              {/* The reading layout: two panes that swap, or the three-pane split. */}
              <div className="hidden items-center gap-0.5 rounded-md border border-hairline p-0.5 xl:flex">
                <button
                  type="button"
                  onClick={() => onChangeReadingMode('list')}
                  className={cn(
                    'icon-btn h-6 w-6',
                    readingMode === 'list' && 'bg-accent-subtle text-accent!',
                  )}
                  aria-label="List view"
                  data-tip="List"
                >
                  <List className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => onChangeReadingMode('split')}
                  className={cn(
                    'icon-btn h-6 w-6',
                    readingMode === 'split' && 'bg-accent-subtle text-accent!',
                  )}
                  aria-label="Split view"
                  data-tip="Split"
                >
                  <Columns2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </>
        )}
      </div>

      {/* The quick-filter strip. */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-subtle-line bg-surface-app/60 px-3 py-1.5 dark:bg-surface-rail/60">
        <div className="flex min-w-0 items-center gap-1 overflow-x-auto">
          {filterTabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => onQuickFilterChange(tab.id)}
              className={cn(
                'shrink-0 whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                quickFilter === tab.id
                  ? 'border border-hairline bg-surface-primary text-accent shadow-xs dark:bg-surface-inset'
                  : 'border border-transparent text-ink-muted hover:bg-surface-hover hover:text-ink',
              )}
            >
              {tab.label}
            </button>
          ))}
        </div>
        {hasSearch && (
          <button
            type="button"
            onClick={onClearSearch}
            className="shrink-0 text-xs font-medium text-accent hover:underline"
          >
            Clear search
          </button>
        )}
      </div>

      {/* The list, or its honest empty and error states. */}
      <div className="scroll-area flex-1 overflow-y-auto">
        {error && (
          <div role="alert" className="px-6 py-10 text-center text-xs font-medium text-bad">
            {error}
          </div>
        )}

        {!error && loading && rows.length === 0 ? (
          <SkeletonRows />
        ) : !error && rows.length === 0 ? (
          <InboxEmptyState
            title={title}
            hasSearch={hasSearch}
            quickFilter={quickFilter}
            onClearSearch={onClearSearch}
            onOpenCompose={onOpenCompose}
            showCompose={showRecipient ? title !== 'Sent' : true}
          />
        ) : (
          <>
            <ul>
              {rows.map((row) => (
                <MessageRow
                  key={row.id}
                  row={row}
                  showRecipient={showRecipient}
                  isSelected={row.id === selectedId}
                  isChecked={checkedIds.includes(row.id)}
                  canArchive={canArchive}
                  onSelect={() => onSelect(row)}
                  onToggle={() => onCheckedIdsChange(
                    checkedIds.includes(row.id)
                      ? checkedIds.filter((id) => id !== row.id)
                      : [...checkedIds, row.id],
                  )}
                  onStar={() => onToggleStar(row)}
                  onTrash={() => onTrash(row)}
                  onArchive={() => onArchive(row)}
                  onRead={() => onToggleRead(row)}
                />
              ))}
            </ul>

            {nextPosition !== null && !loading && (
              <div className="px-4 py-3 text-center">
                <button
                  type="button"
                  onClick={onLoadOlder}
                  className="rounded-lg px-4 py-2 text-xs font-medium text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink"
                >
                  Load older messages
                </button>
              </div>
            )}
          </>
        )}
      </div>

      {/* The keyboard register, a quiet line where the keyboard is the
          point. */}
      {checkedIds.length === 0 && !loading && rows.length > 0 && (
        <div className="hidden shrink-0 flex-wrap items-center justify-center gap-x-3 gap-y-1 border-t border-subtle-line bg-surface-app/40 px-3 py-1.5 text-[11px] text-ink-faint lg:flex dark:bg-surface-rail/40">
          <Hint keys="j k" label="navigate" />
          <Hint keys="x" label="select" />
          <Hint keys="s" label="star" />
          <Hint keys="r" label="read" />
          <Hint keys="d" label="trash" />
          <Hint keys="c" label="compose" />
          <Hint keys="/" label="search" />
        </div>
      )}
    </section>
  );
}

/* The list's skeleton: the shape of the thing, before the thing. */
function SkeletonRows() {
  return (
    <div aria-hidden className="divide-y divide-subtle-line">
      {Array.from({ length: 6 }).map((_, index) => (
        <div key={index} className="flex items-start gap-2.5 px-3 py-2.5">
          <div className="h-8 w-8 shrink-0 animate-pulse rounded-full bg-surface-subtle" />
          <div className="w-4 shrink-0" />
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <div className="flex items-center justify-between">
              <div className="h-3.5 w-32 animate-pulse rounded bg-surface-subtle" />
              <div className="h-3 w-10 animate-pulse rounded bg-surface-subtle" />
            </div>
            <div className="h-3 w-3/5 animate-pulse rounded bg-surface-subtle" />
            <div className="h-3 w-4/5 animate-pulse rounded bg-surface-subtle/70" />
          </div>
        </div>
      ))}
    </div>
  );
}

/* The honest empties: what is here, and what to do, in one place. */
function InboxEmptyState({
  title,
  hasSearch,
  quickFilter,
  onClearSearch,
  onOpenCompose,
  showCompose,
}: {
  title: string;
  hasSearch: boolean;
  quickFilter: QuickFilter;
  onClearSearch: () => void;
  onOpenCompose: () => void;
  showCompose: boolean;
}) {
  const body =
    quickFilter !== 'all'
      ? 'Nothing in this view. Show all, or clear the search, and the messages will be back.'
      : hasSearch
        ? `Nothing in ${title.toLowerCase()} matches that search.`
        : title === 'Inbox'
          ? 'Messages that arrive for this mailbox will land here.'
          : title === 'Sent'
            ? 'Messages you send will stay here.'
            : title === 'Drafts'
              ? 'Save a half-written message and it will be waiting here.'
              : `Messages filed under ${title.toLowerCase()} will appear here.`;

  return (
    <EmptyState
      icon={<Inbox />}
      title={hasSearch ? `No results in ${title}` : `No messages in ${title}`}
      hint={body}
      action={
        hasSearch ? (
          <Button variant="secondary" size="sm" onClick={onClearSearch}>
            Clear search & filters
          </Button>
        ) : showCompose ? (
          <Button variant="primary" size="sm" onClick={onOpenCompose}>
            Compose Email
          </Button>
        ) : null
      }
    />
  );
}

/* One message: compact, consistent, and its time earns its actions. */
function MessageRow({
  row,
  showRecipient,
  isSelected,
  isChecked,
  canArchive,
  onSelect,
  onToggle,
  onStar,
  onTrash,
  onArchive,
  onRead,
}: {
  row: MessageSummary;
  showRecipient: boolean;
  isSelected: boolean;
  isChecked: boolean;
  canArchive: boolean;
  onSelect: () => void;
  onToggle: () => void;
  onStar: () => void;
  onTrash: () => void;
  onArchive: () => void;
  onRead: () => void;
}) {
  const sender = row.from ?? { name: null, email: '(undisclosed)' };
  const headline = showRecipient
    ? `To: ${row.to[0]?.email ?? '(no recipient)'}`
    : (sender.name ?? sender.email);

  return (
    <li
      onClick={onSelect}
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect();
        }
      }}
      className={cn(
        'group relative flex cursor-pointer items-start gap-2.5 px-3 py-2.5 transition-colors',
        isSelected
          ? 'bg-surface-selected'
          : isChecked
            ? 'bg-accent-subtle/50'
            : !row.seen
              ? 'bg-surface-primary hover:bg-surface-hover'
              : 'bg-surface-subtle/60 hover:bg-surface-hover',
      )}
    >
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onToggle();
        }}
        aria-label={`Select message ${row.subject}`}
        className={cn(
          'mt-2 shrink-0 text-ink-faint transition-colors hover:text-ink',
          isChecked && 'text-accent',
        )}
      >
        {isChecked ? <Check className="h-3.5 w-3.5" /> : <Square className="h-3.5 w-3.5" />}
      </button>

      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onStar();
        }}
        aria-label={row.flagged ? 'Remove star' : 'Star message'}
        className={cn(
          'mt-2 shrink-0 transition-colors',
          row.flagged ? 'text-warn' : 'text-ink-faint hover:text-warn',
        )}
      >
        <Star className="h-4 w-4" fill={row.flagged ? 'currentColor' : 'none'} />
      </button>

      <SenderAvatar email={sender.email} initials={initialsFor(row.from)} size="sm" />

      {/* The words: who, what, and the first of the message. */}
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span
            className={cn(
              'min-w-0 flex-1 truncate text-[13px]',
              row.seen ? 'font-medium text-ink' : 'font-bold text-ink-strong',
            )}
          >
            {headline}
          </span>
          {/* The time, which the quick actions replace on hover. */}
          <span className="shrink-0 font-mono text-[11px] tabular-nums text-ink-faint group-hover:hidden">
            {formatEmailTimestamp(row.receivedAt)}
          </span>
          <span
            className="hidden shrink-0 items-center gap-0.5 group-hover:flex"
            onClick={(e) => e.stopPropagation()}
          >
            {canArchive && (
              <button
                type="button"
                onClick={onArchive}
                className="icon-btn h-6 w-6"
                aria-label="Archive message"
                data-tip="Archive"
              >
                <Archive className="h-3.5 w-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={onRead}
              className="icon-btn h-6 w-6"
              aria-label={row.seen ? 'Mark as unread' : 'Mark as read'}
              data-tip={row.seen ? 'Unread' : 'Read'}
            >
              {row.seen ? <Mail className="h-3.5 w-3.5" /> : <MailOpen className="h-3.5 w-3.5" />}
            </button>
            <button
              type="button"
              onClick={onTrash}
              className="icon-btn h-6 w-6 hover:text-bad!"
              aria-label="Move to trash"
              data-tip="Trash"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </span>
        </div>

        <div className="mt-0.5 flex items-center gap-1.5">
          <span
            className={cn(
              'min-w-0 truncate text-xs',
              row.seen ? 'text-ink' : 'font-semibold text-ink-strong',
            )}
          >
            {row.subject || '(No subject)'}
          </span>
          {row.preview && (
            <span className="min-w-0 truncate text-xs text-ink-muted">— {row.preview}</span>
          )}
          {row.hasAttachment && (
            <span className="ml-auto shrink-0 text-ink-faint">
              <Paperclip className="h-3 w-3" />
            </span>
          )}
        </div>
      </div>
    </li>
  );
}

function Hint({ keys, label }: { keys: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1">
      <kbd className="rounded border border-hairline bg-surface-primary px-1 font-mono text-[10px] text-ink-muted dark:border-hairline dark:bg-surface-inset">
        {keys}
      </kbd>
      <span>{label}</span>
    </span>
  );
}
