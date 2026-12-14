'use client';

import { useState } from 'react';
import {
  CheckSquare,
  FolderInput,
  Inbox,
  LoaderCircle,
  Mail,
  MailOpen,
  Paperclip,
  Square,
  Star,
  Trash2,
} from 'lucide-react';

import { moveDestinations } from '@/lib/mailbox/folders';
import { formatEmailTimestamp, initialsFor } from '@/lib/mailbox/format';
import { TipButton } from '@/components/ui';

import { SenderAvatar } from './sender-avatar';
import type { Mailbox, MessageSummary, QuickFilter } from '@/lib/mailbox/types';

export type BulkAction = 'mark_read' | 'mark_unread' | 'move_folder' | 'delete';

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
  quickFilter: QuickFilter;
  onQuickFilterChange: (filter: QuickFilter) => void;
  hasSearch: boolean;
  selectedId: string | null;
  onSelect: (row: MessageSummary) => void;
  onToggleStar: (row: MessageSummary) => void;
  /** The row's contextual delete: to the trash, or gone, in the trash. */
  onTrash: (row: MessageSummary) => void;
  onBulk: (action: BulkAction, target?: string) => void;
  onEmptyTrash: () => void;
  onOpenCompose: () => void;
  mailboxes: Mailbox[];
  checkedIds: string[];
  onCheckedIdsChange: (ids: string[]) => void;
}

/**
 * The middle pane: the folder's heading, the quick-filter tabs or the bulk
 * bar, the message window, and the "load older" tail.
 *
 * Selection and the quick filter live in the app (they move the URL and
 * the list); this pane owns only which of the loaded window is checked.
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
  quickFilter,
  onQuickFilterChange,
  hasSearch,
  selectedId,
  onSelect,
  onToggleStar,
  onTrash,
  onBulk,
  onEmptyTrash,
  onOpenCompose,
  mailboxes,
  checkedIds,
  onCheckedIdsChange,
}: ListPaneProps) {
  const [moveDropdownOpen, setMoveDropdownOpen] = useState(false);
  const allChecked = rows.length > 0 && checkedIds.length === rows.length;

  function toggleSelectAll() {
    onCheckedIdsChange(allChecked ? [] : rows.map((row) => row.id));
  }

  function toggleOne(id: string) {
    onCheckedIdsChange(
      checkedIds.includes(id)
        ? checkedIds.filter((item) => item !== id)
        : [...checkedIds, id],
    );
  }

  function runBulk(action: BulkAction, target?: string) {
    if (checkedIds.length === 0) return;
    onBulk(action, target);
    setMoveDropdownOpen(false);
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
      className="flex h-full flex-col border-r border-rail bg-white dark:border-rail dark:bg-surface"
    >
      {/* Folder Heading & Actions */}
      <div className="shrink-0 space-y-2.5 border-b border-rail px-4 pb-2.5 pt-3.5 dark:border-rail">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-baseline gap-2">
            <h1 className="truncate font-display text-lg font-bold text-text">
              {title}
            </h1>
            <span className="shrink-0 font-mono text-xs tabular-nums text-text-dim">
              {rows.length}
            </span>
          </div>

          {isTrash && rows.length > 0 && (
            <button
              type="button"
              onClick={onEmptyTrash}
              className="shrink-0 whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs font-medium text-danger transition-colors hover:bg-danger-soft dark:text-danger dark:hover:bg-danger-soft"
            >
              Empty Trash
            </button>
          )}
        </div>

        {/* Segmented Filter Bar OR Bulk Selection Bar */}
        {checkedIds.length > 0 ? (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-accent/30 bg-accent-soft px-2 py-1 dark:border-accent/30 dark:bg-accent-soft">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={toggleSelectAll}
                className="rounded p-1 text-accent"
                aria-label="Deselect all"
              >
                <CheckSquare className="h-4 w-4" />
              </button>
              <span className="text-xs font-semibold tabular-nums text-accent dark:text-accent">
                {checkedIds.length} selected
              </span>
            </div>

            <div className="flex items-center gap-0.5">
              <TipButton
                tip="Mark as read"
                tipBelow
                onClick={() => runBulk('mark_read')}
                className="h-7 w-7 rounded-md bg-transparent text-accent hover:bg-accent-soft hover:text-accent"
              >
                <MailOpen className="h-4 w-4" />
              </TipButton>
              <TipButton
                tip="Mark as unread"
                tipBelow
                onClick={() => runBulk('mark_unread')}
                className="h-7 w-7 rounded-md bg-transparent text-accent hover:bg-accent-soft hover:text-accent"
              >
                <Mail className="h-4 w-4" />
              </TipButton>

              {/* Move to folder dropdown */}
              <div className="relative">
                <TipButton
                  tip="Move to folder"
                  tipBelow
                  active={moveDropdownOpen}
                  onClick={() => setMoveDropdownOpen((p) => !p)}
                  className="h-7 w-7 rounded-md bg-transparent text-accent hover:bg-accent-soft hover:text-accent"
                >
                  <FolderInput className="h-4 w-4" />
                </TipButton>
                {moveDropdownOpen && (
                  <div className="absolute right-0 top-full z-30 mt-1 w-44 rounded-lg border border-rail bg-white py-1 shadow-lg dark:border-rail-light dark:bg-surface">
                    {destinations.map((dest) => (
                      <button
                        key={dest.id}
                        type="button"
                        onClick={() => runBulk('move_folder', dest.id)}
                        className="w-full truncate px-3 py-1.5 text-left text-xs text-text hover:bg-surface-2 dark:text-text dark:hover:bg-surface-2"
                      >
                        {dest.name}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <TipButton
                tip={isTrash ? 'Delete forever' : 'Move to Trash'}
                tipBelow
                onClick={() => runBulk('delete')}
                className="h-7 w-7 rounded-md bg-transparent text-danger hover:bg-danger-soft hover:text-danger"
              >
                <Trash2 className="h-4 w-4" />
              </TipButton>
            </div>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={toggleSelectAll}
              disabled={rows.length === 0}
              className="shrink-0 rounded p-1.5 text-text-dim hover:text-text disabled:opacity-40 dark:hover:text-text"
              aria-label="Select all messages"
              title="Select all"
            >
              <Square className="h-4 w-4" />
            </button>

            <div className="flex flex-1 items-center gap-1 rounded-lg bg-surface-2 p-0.5 dark:bg-surface-2">
              {filterTabs.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => onQuickFilterChange(tab.id)}
                  className={`flex-1 whitespace-nowrap rounded-md px-2 py-1 text-xs font-medium transition-colors ${
                    quickFilter === tab.id
                      ? 'bg-white text-accent shadow-xs dark:bg-surface dark:text-accent'
                      : 'text-text-muted hover:text-text dark:text-text-dim dark:hover:text-text'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Scrollable Email List */}
      <div className="scroll-area flex-1 divide-y divide-rail overflow-y-auto dark:divide-rail">
        {error && (
          <div
            role="alert"
            className="px-6 py-10 text-center text-xs font-medium text-danger"
          >
            {error}
          </div>
        )}

        {!error && loading && rows.length === 0 ? (
          <div className="flex flex-col items-center px-6 py-16 text-text-dim">
            <LoaderCircle className="h-6 w-6 animate-spin" />
          </div>
        ) : !error && rows.length === 0 ? (
          <div className="px-6 py-16 text-center">
            <Inbox className="mx-auto mb-3 h-8 w-8 text-text-muted dark:text-text-muted" />
            <p className="font-display text-sm font-semibold text-text">
              {hasSearch ? `No results in ${title}` : `No messages in ${title}`}
            </p>
            <p className="mb-4 mt-1 text-xs text-text-muted">
              {quickFilter !== 'all'
                ? 'Try switching back to All messages or clearing your search.'
                : hasSearch
                  ? 'Nothing in this folder matches that search.'
                  : 'Messages routed or sent here will appear automatically.'}
            </p>
            {quickFilter === 'all' && !hasSearch && (
              <button
                type="button"
                onClick={onOpenCompose}
                className="rounded-lg bg-accent px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-accent-hover"
              >
                Compose Email
              </button>
            )}
          </div>
        ) : (
          <>
            {rows.map((row) => {
              const isSelected = row.id === selectedId;
              const isChecked = checkedIds.includes(row.id);
              const sender = row.from ?? { name: null, email: '(undisclosed)' };
              const headline = showRecipient
                ? `To: ${row.to[0]?.email ?? '(no recipient)'}`
                : (sender.name ?? sender.email);

              return (
                <div
                  key={row.id}
                  onClick={() => onSelect(row)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onSelect(row);
                    }
                  }}
                  className={`group relative flex cursor-pointer items-start gap-2.5 px-3 py-2.5 transition-colors ${
                    isSelected
                      ? 'bg-accent-soft'
                      : !row.seen
                        ? 'bg-white hover:bg-surface-2 dark:hover:bg-surface-2/60'
                        : 'bg-surface-2/50 hover:bg-surface-2'
                  }`}
                >
                  {/* The sender's face — the app's picture or their Gravatar,
                      the initials when neither exists */}
                  <SenderAvatar
                    email={sender.email}
                    initials={initialsFor(row.from)}
                    size="sm"
                  />

                  {/* Selection checkbox + Star */}
                  <div
                    className="flex shrink-0 flex-col items-center gap-1.5 pt-0.5"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      onClick={() => toggleOne(row.id)}
                      className={`rounded p-0.5 transition-colors ${
                        isChecked
                          ? 'text-accent'
                          : 'text-text-muted hover:text-text-muted dark:text-text-muted dark:hover:text-text-dim'
                      }`}
                      aria-label={`Select message ${row.subject}`}
                    >
                      {isChecked ? (
                        <CheckSquare className="h-4 w-4" />
                      ) : (
                        <Square className="h-4 w-4" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => onToggleStar(row)}
                      className={`rounded p-0.5 transition-colors ${
                        row.flagged
                          ? 'text-warning'
                          : 'text-text-muted hover:text-warning dark:text-text-muted'
                      }`}
                      aria-label={row.flagged ? 'Remove star' : 'Star message'}
                    >
                      <Star
                        className="h-4 w-4"
                        fill={row.flagged ? 'currentColor' : 'none'}
                      />
                    </button>
                  </div>

                  {/* Message Summary Content */}
                  <div className="min-w-0 flex-1">
                    <div className="mb-0.5 flex items-center justify-between gap-2">
                      <span
                        className={`truncate text-sm ${
                          !row.seen
                            ? 'font-bold text-text'
                            : 'font-medium text-text'
                        }`}
                      >
                        {headline}
                      </span>
                      {/* The time, and the clip when there is one — the
                          row's second line stays for the subject, so a row
                          carries its facts at a glance. */}
                      <span className="flex shrink-0 items-center gap-1.5 font-mono text-[11px] tabular-nums text-text-dim">
                        {row.hasAttachment && (
                          <Paperclip aria-label="has attachment" className="h-3 w-3" />
                        )}
                        {formatEmailTimestamp(row.receivedAt)}
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <div
                        className={`min-w-0 truncate text-xs ${
                          !row.seen
                            ? 'font-semibold text-accent'
                            : 'font-medium text-text'
                        }`}
                      >
                        {row.subject || '(No subject)'}
                      </div>
                    </div>

                    <p className="mt-0.5 truncate pr-8 text-xs text-text-muted">
                      {row.preview || (showRecipient ? 'No content' : '')}
                    </p>
                  </div>

                  {/* The row's contextual delete: it earns the row on hover
                      and on keyboard focus, so the list stays quiet until
                      the person is over the message that owns it. */}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onTrash(row);
                    }}
                    data-tip={isTrash ? 'Delete forever' : 'Move to Trash'}
                    className="tip-btn tip-below absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1.5 text-text-dim opacity-0 transition-opacity hover:bg-danger-soft hover:text-danger focus-visible:opacity-100 group-hover:opacity-100"
                    aria-label={isTrash ? `Delete ${row.subject} forever` : `Move ${row.subject} to Trash`}
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              );
            })}

            {nextPosition !== null && !loading && (
              <div className="px-4 py-3 text-center">
                <button
                  type="button"
                  onClick={onLoadOlder}
                  className="rounded-lg px-4 py-2 text-xs font-medium text-text-muted hover:bg-surface-2 dark:text-text-muted dark:hover:bg-surface-2"
                >
                  Load older messages
                </button>
              </div>
            )}
          </>
        )}
      </div>

      {/* The shortcuts the list answers to — a quiet line, on the wide
          screens where the keyboard is the point. */}
      {checkedIds.length === 0 && (
        <div className="flex shrink-0 flex-wrap items-center justify-center gap-x-4 gap-y-1 border-t border-rail bg-surface-2/60 px-3 py-1.5 text-[11px] text-text-dim lg:flex dark:border-rail">
          <Hint key="jk" keys="j k" label="navigate" />
          <Hint key="x" keys="x" label="select" />
          <Hint key="s" keys="s" label="star" />
          <Hint key="r" keys="r" label="read" />
          <Hint key="d" keys="d" label="trash" />
          <Hint key="c" keys="c" label="compose" />
          <Hint key="/" keys="/" label="search" />
        </div>
      )}
    </section>
  );
}

function Hint({ keys, label }: { keys: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1">
      <kbd className="rounded border border-rail bg-surface px-1 font-mono text-[10px] text-text-muted dark:border-rail-light dark:bg-surface-2">
        {keys}
      </kbd>
      <span>{label}</span>
    </span>
  );
}
