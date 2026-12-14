'use client';

import { useEffect, useState } from 'react';
import {
  Archive,
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Edit3,
  Forward,
  Mail,
  MailOpen,
  MailWarning,
  MoreHorizontal,
  Printer,
  Reply,
  RotateCcw,
  Star,
  Trash2,
} from 'lucide-react';

import { TipButton } from '@/components/mail/primitives';
import { Button } from '@/components/mail/button';
import { SafeHtmlBody } from '@/components/mail/safe-html';
import {
  AttachmentGrid,
  type MailPart,
} from '@/components/mail/attachment-grid';
import { cn } from '@/components/mail/cn';
import { fetchPart, partUrl } from '@/lib/mailbox/api';
import { moveDestinations, folderTitle } from '@/lib/mailbox/folders';
import {
  addressList,
  formatBytes,
  formatFullTimestamp,
  initialsFor,
} from '@/lib/mailbox/format';
import type { Mailbox, MessageDetail } from '@/lib/mailbox/types';

import { SenderAvatar } from './sender-avatar';

interface DetailPaneProps {
  message: MessageDetail | null;
  loading: boolean;
  error: string | null;
  /** The active folder's slug; "drafts" and "trash" change the action bar. */
  folderKey: string;
  mailboxes: Mailbox[];
  /** The account has an archive mailbox: the Archive control shows. */
  canArchive: boolean;
  onBackMobile: () => void;
  /** The list-mode reader is full-viewport: its Back button stays on desktop too. */
  showBackOnDesktop?: boolean;
  /** The folder walk: the message above and below in this view. */
  onPrev: () => void;
  onNext: () => void;
  canPrev: boolean;
  canNext: boolean;
  /** "N of M" for the walk's readout. */
  positionInWindow: number;
  windowSize: number;
  onToggleStar: (id: string) => void;
  onToggleRead: (id: string) => void;
  onMove: (id: string, toMailbox: string) => void;
  onRestore: (id: string) => void;
  onDelete: (id: string) => void;
  onArchive: (id: string) => void;
  onReportSpam: (id: string) => void;
  onReply: (message: MessageDetail) => void;
  onReplyAll: (message: MessageDetail) => void;
  onForward: (message: MessageDetail) => void;
  onEditDraft: (message: MessageDetail) => void;
}

/**
 * The reading workspace: the message, directly in the pane.
 *
 * The reference reader's one rule, kept: no nested cards, no inner
 * scrollbars. The bar sits above; everything under it is one surface
 * that scrolls as a whole, and the body is the app's own typed
 * elements — the sanitized tree, not a stranger's frame. The bar's
 * controls are the message's real moves: archive when the account has
 * an archive, report when it is not already in the spam folder,
 * restore inside the trash, and the walk through the folder's window.
 */
export function DetailPane({
  message,
  loading,
  error,
  folderKey,
  mailboxes,
  canArchive,
  onBackMobile,
  showBackOnDesktop = false,
  onPrev,
  onNext,
  canPrev,
  canNext,
  positionInWindow,
  windowSize,
  onToggleStar,
  onToggleRead,
  onMove,
  onRestore,
  onDelete,
  onArchive,
  onReportSpam,
  onReply,
  onReplyAll,
  onForward,
  onEditDraft,
}: DetailPaneProps) {
  const [folderMenuOpen, setFolderMenuOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  // The full header: the message's own facts, opened on demand.
  const [detailsOpen, setDetailsOpen] = useState(false);

  // A new message is a new reader: the menus and the header close with
  // the old one.
  useEffect(() => {
    setDetailsOpen(false);
    setFolderMenuOpen(false);
    setMoreOpen(false);
  }, [message?.id]);

  if (!message) {
    return (
      <div className="flex h-full flex-1 flex-col items-center justify-center bg-surface-primary p-8 text-center dark:bg-surface-primary">
        {loading ? (
          <div className="h-5 w-5 animate-spin rounded-full border-2 border-ink-faint border-t-accent" />
        ) : error ? (
          <p className="max-w-xs text-xs font-medium text-bad">{error}</p>
        ) : (
          <>
            <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-surface-subtle text-ink-faint">
              <MailOpen className="h-5 w-5" />
            </div>
            <h2 className="font-display text-base font-semibold text-ink-strong">
              Select a message to read
            </h2>
            <p className="mt-1 max-w-xs text-xs text-ink-muted">
              Choose any message from the list to read its full text and
              attachments here.
            </p>
          </>
        )}
      </div>
    );
  }

  const isDrafts = folderKey === 'drafts';
  const isTrash = folderKey === 'trash';
  const isSpam = folderKey === 'spam';
  const destinations = moveDestinations(mailboxes);

  // The attachment's own bytes, by part reference. A part is an
  // attachment when it carries a name; the message's two named-less
  // text/html bodies are the parts that are not.
  const attachmentParts: MailPart[] = [];
  message.parts.forEach((part, index) => {
    const isBody =
      part.name === null &&
      (part.type === 'text/plain' || part.type === 'text/html');
    if (isBody) return;
    attachmentParts.push({
      partRef: part.partId ?? String(index),
      name: part.name,
      type: part.type,
      size: part.size,
    });
  });

  const senderName =
    message.from?.name?.trim() || message.from?.email || '(undisclosed)';

  return (
    <article className="flex h-full min-w-0 flex-1 flex-col overflow-hidden bg-surface-primary dark:bg-surface-primary">
      {/* The sticky action bar: the message's moves, and the walk. */}
      <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-subtle-line px-3 sm:px-5">
        <div className="flex min-w-0 items-center gap-1">
          <button
            type="button"
            onClick={onBackMobile}
            className={cn(
              'flex min-h-[36px] items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-ink transition-colors hover:bg-surface-hover',
              showBackOnDesktop ? 'inline-flex' : 'lg:hidden',
            )}
          >
            <ArrowLeft className="h-4 w-4" />
            <span>Back</span>
          </button>

          {/* The walk: up and down the folder's window, in the order the
              list shows it. This build carries no reply links, so the
              reader walks messages, not conversations. */}
          <TipButton
            tip="Previous message"
            onClick={onPrev}
            disabled={!canPrev}
            className="hidden sm:inline-flex"
          >
            <ChevronLeft className="h-4 w-4" />
          </TipButton>
          <TipButton
            tip="Next message"
            onClick={onNext}
            disabled={!canNext}
            className="hidden sm:inline-flex"
          >
            <ChevronRight className="h-4 w-4" />
          </TipButton>

          <span className="ml-1 hidden shrink-0 font-mono text-[11px] tabular-nums text-ink-faint sm:inline">
            {positionInWindow > 0 ? `${positionInWindow} of ${windowSize}` : ''}
          </span>

          {isDrafts ? (
            <Button
              variant="primary"
              size="sm"
              className="ml-1"
              onClick={() => onEditDraft(message)}
            >
              <Edit3 className="h-3.5 w-3.5" />
              Edit Draft
            </Button>
          ) : (
            <>
              <Button
                variant="primary"
                size="sm"
                className="ml-1"
                onClick={() => onReply(message)}
              >
                <Reply className="h-3.5 w-3.5" />
                Reply
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => onForward(message)}
              >
                <Forward className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Forward</span>
              </Button>
              {message.cc.length > 0 && (
                <Button
                  variant="secondary"
                  size="sm"
                  className="hidden xl:inline-flex"
                  onClick={() => onReplyAll(message)}
                >
                  <Reply className="h-3.5 w-3.5" />
                  Reply all
                </Button>
              )}
            </>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          {canArchive && !isTrash && folderKey !== 'archive' && (
            <TipButton
              tip="Archive"
              onClick={() => onArchive(message.id)}
              className="hidden sm:inline-flex"
            >
              <Archive className="h-4 w-4" />
            </TipButton>
          )}
          {!isSpam && !isDrafts && (
            <TipButton
              tip="Report spam"
              onClick={() => onReportSpam(message.id)}
              className="hidden sm:inline-flex"
            >
              <MailWarning className="h-4 w-4" />
            </TipButton>
          )}

          <TipButton
            tip={message.flagged ? 'Unstar message' : 'Star message'}
            active={message.flagged}
            onClick={() => onToggleStar(message.id)}
            className={cn(message.flagged && 'text-warn!')}
          >
            <Star className="h-4 w-4" fill={message.flagged ? 'currentColor' : 'none'} />
          </TipButton>

          <TipButton
            tip={message.seen ? 'Mark as unread' : 'Mark as read'}
            onClick={() => onToggleRead(message.id)}
          >
            {message.seen ? <Mail className="h-4 w-4" /> : <MailOpen className="h-4 w-4" />}
          </TipButton>

          <div className="relative">
            <TipButton
              tip="Move to folder"
              active={folderMenuOpen}
              onClick={() => setFolderMenuOpen((open) => !open)}
              className="hidden sm:inline-flex"
            >
              <FolderGlyph />
            </TipButton>
            {folderMenuOpen && (
              <div className="absolute right-0 top-full z-30 mt-1.5 w-48 rounded-lg border border-hairline bg-surface-primary py-1.5 shadow-lg dark:border-hairline">
                <div className="px-3 py-1 text-[11px] font-semibold text-ink-faint">
                  Move to folder
                </div>
                {destinations.map((dest) => (
                  <button
                    key={dest.id}
                    type="button"
                    onClick={() => {
                      onMove(message.id, dest.id);
                      setFolderMenuOpen(false);
                    }}
                    className="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-ink transition-colors hover:bg-surface-hover"
                  >
                    <span className="truncate">{dest.name}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {isTrash && (
            <TipButton
              tip="Restore to Inbox"
              onClick={() => onRestore(message.id)}
              className="text-accent!"
            >
              <RotateCcw className="h-4 w-4" />
            </TipButton>
          )}

          <TipButton
            tip={isTrash ? 'Delete permanently' : 'Move to Trash'}
            onClick={() => onDelete(message.id)}
            className="hover:text-bad!"
          >
            <Trash2 className="h-4 w-4" />
          </TipButton>

          <div className="relative">
            <TipButton
              tip="More"
              active={moreOpen}
              onClick={() => setMoreOpen((open) => !open)}
            >
              <MoreHorizontal className="h-4 w-4" />
            </TipButton>
            {moreOpen && (
              <div className="absolute right-0 top-full z-30 mt-1.5 w-44 rounded-lg border border-hairline bg-surface-primary py-1.5 shadow-lg dark:border-hairline">
                <button
                  type="button"
                  onClick={() => {
                    setDetailsOpen((open) => !open);
                    setMoreOpen(false);
                  }}
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-ink transition-colors hover:bg-surface-hover"
                >
                  <MailOpen className="h-3.5 w-3.5 text-ink-muted" />
                  {detailsOpen ? 'Hide details' : 'Show details'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    window.print();
                    setMoreOpen(false);
                  }}
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-ink transition-colors hover:bg-surface-hover"
                >
                  <Printer className="h-3.5 w-3.5 text-ink-muted" />
                  Print
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* The one scroll: the whole reading surface, nothing nested. */}
      <div className="scroll-area flex-1 overflow-y-auto">
        <div className="mx-auto max-w-5xl px-4 py-6 sm:px-8">
          {/* The subject, and the message's standing. */}
          <h2 className="text-balance font-display text-xl font-bold tracking-tight text-ink-strong sm:text-2xl">
            {message.subject || '(No subject)'}
          </h2>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-ink-muted">
            <span>{folderTitle(mailboxes, folderKey)}</span>
            {message.junk && (
              <span className="inline-flex items-center gap-1.5 font-medium text-warn">
                <span aria-hidden>·</span>
                Spam
              </span>
            )}
            {message.flagged && (
              <span className="inline-flex items-center gap-1.5 font-medium text-warn">
                <span aria-hidden>·</span>
                Starred
              </span>
            )}
            {message.seen && (
              <span className="inline-flex items-center gap-1.5">
                <span aria-hidden>·</span>
                Read
              </span>
            )}
          </div>

          <hr className="my-4 border-subtle-line" />

          {/* The sender: the face, the name, the address, and the line
              that opens the full header. */}
          <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
            <div className="flex min-w-0 items-center gap-3">
              <SenderAvatar
                email={message.from?.email ?? ''}
                initials={initialsFor(message.from)}
              />
              <div className="min-w-0">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <span className="text-sm font-semibold text-ink-strong">
                    {senderName}
                  </span>
                  {message.from && (
                    <span className="truncate font-mono text-xs text-ink-faint">
                      &lt;{message.from.email}&gt;
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setDetailsOpen((open) => !open)}
                  className={cn(
                    'mt-0.5 block truncate text-xs transition-colors',
                    detailsOpen
                      ? 'text-ink'
                      : 'text-ink-muted hover:text-ink',
                  )}
                >
                  To: {addressList(message.to) || '(undisclosed)'}
                  {message.cc.length > 0 ? ` · Cc: ${addressList(message.cc)}` : ''}
                </button>
              </div>
            </div>

            <div className="shrink-0 font-mono text-xs tabular-nums text-ink-faint">
              {formatFullTimestamp(message.receivedAt)}
            </div>
          </div>

          {/* The full header, opened from the "To" line or the More menu.
              The one line in it the account does not have is said
              plainly: this build keeps no reply links. */}
          {detailsOpen && (
            <dl className="mt-4 grid grid-cols-1 gap-x-6 gap-y-2.5 rounded-card border border-subtle-line bg-surface-subtle p-4 text-xs sm:grid-cols-2 dark:bg-surface-inset">
              <HeaderField
                label="From"
                value={addressList(message.from ? [message.from] : []) || '(undisclosed)'}
              />
              <HeaderField label="To" value={addressList(message.to) || '(undisclosed)'} />
              {message.cc.length > 0 ? (
                <HeaderField label="Cc" value={addressList(message.cc)} />
              ) : null}
              <HeaderField
                label="Received"
                value={formatFullTimestamp(message.receivedAt)}
              />
              <HeaderField label="Size" value={formatBytes(message.size)} />
              <HeaderField
                label="Status"
                value={
                  [
                    message.seen ? 'read' : 'unread',
                    message.flagged ? 'starred' : null,
                    message.junk ? 'spam' : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')
                }
              />
              <HeaderField
                label="Conversation"
                value="No reply links in this build — messages read as single items"
              />
            </dl>
          )}

          {/* The message's attachments, typed by the bytes themselves. */}
          {attachmentParts.length > 0 && (
            <div className="mt-5">
              <AttachmentGrid
                parts={attachmentParts}
                partUrl={(ref) => partUrl(message.id, ref)}
                fetchPart={(ref) => fetchPart(message.id, ref)}
              />
            </div>
          )}

          {/* The body: the sanitized tree in the app's own type, or the
              plain text when there is no HTML. */}
          <div className="mt-6">
            {message.html ? (
              <SafeHtmlBody html={message.html} />
            ) : (
              <pre className="max-w-[78ch] whitespace-pre-wrap break-words font-sans text-[14px] leading-relaxed text-ink">
                {message.text ?? message.preview ?? ''}
              </pre>
            )}
          </div>
        </div>
      </div>
    </article>
  );
}

/* The move-to control's glyph, in the kit's line. */
function FolderGlyph() {
  return (
    <svg
      className="h-4 w-4"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z" />
    </svg>
  );
}

/** One row of the full header: the fact's name, and the value the
    message itself carries. */
function HeaderField({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-[10px] font-medium uppercase tracking-wide text-ink-faint">
        {label}
      </dt>
      <dd className="mt-0.5 break-words font-mono text-xs text-ink-muted">{value}</dd>
    </div>
  );
}
