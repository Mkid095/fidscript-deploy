'use client';

import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Edit3,
  Forward,
  FolderInput,
  Info,
  LoaderCircle,
  Mail,
  MailOpen,
  Reply,
  RotateCcw,
  Star,
  Trash2,
} from 'lucide-react';

import { moveDestinations, folderTitle } from '@/lib/mailbox/folders';
import {
  addressList,
  formatBytes,
  formatFullTimestamp,
  initialsFor,
} from '@/lib/mailbox/format';
import { TipButton } from '@/components/ui';
import type { Mailbox, MessageDetail } from '@/lib/mailbox/types';

import { AttachmentGrid, type PartRef } from './attachment-grid';
import { SenderAvatar } from './sender-avatar';

interface DetailPaneProps {
  message: MessageDetail | null;
  loading: boolean;
  error: string | null;
  /** The active folder's slug; "drafts" and "trash" change the action bar. */
  folderKey: string;
  mailboxes: Mailbox[];
  onBackMobile: () => void;
  /** The folder walk: the message above and below in this view. */
  onPrev: () => void;
  onNext: () => void;
  canPrev: boolean;
  canNext: boolean;
  onToggleStar: (id: string) => void;
  onToggleRead: (id: string) => void;
  onMove: (id: string, toMailbox: string) => void;
  onRestore: (id: string) => void;
  onDelete: (id: string) => void;
  onReply: (message: MessageDetail) => void;
  onReplyAll: (message: MessageDetail) => void;
  onForward: (message: MessageDetail) => void;
  onEditDraft: (message: MessageDetail) => void;
}

/**
 * The right pane: the selected message's action bar and its content card.
 *
 * The action bar speaks the reference's language — Reply/Forward, or
 * Edit Draft in the drafts folder — and every action is a real move the
 * back end makes: star, read state, folder move, restore, delete. The
 * body renders in a sandboxed frame when it is HTML, plain text when it
 * is not.
 */
export function DetailPane({
  message,
  loading,
  error,
  folderKey,
  mailboxes,
  onBackMobile,
  onPrev,
  onNext,
  canPrev,
  canNext,
  onToggleStar,
  onToggleRead,
  onMove,
  onRestore,
  onDelete,
  onReply,
  onReplyAll,
  onForward,
  onEditDraft,
}: DetailPaneProps) {
  const [folderMenuOpen, setFolderMenuOpen] = useState(false);
  // The full header: the message's own facts, opened on demand, closed
  // by the same control.
  const [detailsOpen, setDetailsOpen] = useState(false);
  // A new message is a new reader: the header closes with it.
  useEffect(() => {
    setDetailsOpen(false);
  }, [message?.id]);

  if (!message) {
    return (
      <div className="flex h-full flex-1 flex-col items-center justify-center bg-surface-2 p-8 text-center dark:bg-canvas">
        {loading ? (
          <LoaderCircle className="h-6 w-6 animate-spin text-text-dim" />
        ) : error ? (
          <p className="max-w-xs text-xs font-medium text-danger">
            {error}
          </p>
        ) : (
          <>
            <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-xl border border-accent/30 bg-accent-soft text-accent dark:border-accent/30 dark:bg-accent-soft dark:text-accent">
              <MailOpen className="h-6 w-6" />
            </div>
            <h2 className="font-display text-base font-semibold text-text">
              Select a message to read
            </h2>
            <p className="mt-1 max-w-xs text-xs text-text-muted">
              Choose any message from the list to read its full text,
              attachments and history here.
            </p>
          </>
        )}
      </div>
    );
  }

  const isDrafts = folderKey === 'drafts';
  const isTrash = folderKey === 'trash';
  const destinations = moveDestinations(mailboxes);

  const attachmentParts: PartRef[] = message.parts
    .map((part, index) => ({ ...part, partRef: part.partId ?? String(index) }))
    .filter((part) => part.isAttachment);

  const senderName =
    message.from?.name?.trim() || message.from?.email || '(undisclosed)';

  return (
    <article className="flex h-full min-w-0 flex-1 flex-col overflow-hidden bg-canvas">
      {/* Detail Action Bar */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-rail bg-white px-4 py-2.5 dark:border-rail dark:bg-surface sm:px-6">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onBackMobile}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-text hover:bg-surface-2 lg:hidden dark:text-text dark:hover:bg-surface-2"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>Back</span>
          </button>

          {/* The walk through the folder's window: up and down, in the
              order the list shows it. */}
          <TipButton
            tip="Previous message"
            onClick={onPrev}
            disabled={!canPrev}
          >
            <ChevronLeft className="h-4 w-4" />
          </TipButton>
          <TipButton
            tip="Next message"
            onClick={onNext}
            disabled={!canNext}
          >
            <ChevronRight className="h-4 w-4" />
          </TipButton>

          {isDrafts ? (
            <button
              type="button"
              onClick={() => onEditDraft(message)}
              className="inline-flex min-h-[36px] items-center gap-1.5 whitespace-nowrap rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-accent-hover"
            >
              <Edit3 className="h-3.5 w-3.5" />
              <span>Edit Draft</span>
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={() => onReply(message)}
                className="inline-flex min-h-[36px] items-center gap-1.5 whitespace-nowrap rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-accent-hover"
              >
                <Reply className="h-3.5 w-3.5" />
                <span>Reply</span>
              </button>
              <button
                type="button"
                onClick={() => onForward(message)}
                className="inline-flex min-h-[36px] items-center gap-1.5 whitespace-nowrap rounded-lg border border-rail bg-white px-3 py-1.5 text-xs font-medium text-text transition-colors hover:bg-surface-2 dark:border-rail-light dark:bg-surface dark:text-text dark:hover:bg-surface-2"
              >
                <Forward className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Forward</span>
              </button>
              {message.cc.length > 0 && (
                <button
                  type="button"
                  onClick={() => onReplyAll(message)}
                  className="hidden min-h-[36px] items-center gap-1.5 whitespace-nowrap rounded-lg border border-rail bg-white px-3 py-1.5 text-xs font-medium text-text transition-colors hover:bg-surface-2 xl:inline-flex dark:border-rail-light dark:bg-surface dark:text-text dark:hover:bg-surface-2"
                >
                  <Reply className="h-3.5 w-3.5" />
                  <span>Reply all</span>
                </button>
              )}
            </>
          )}
        </div>

        <div className="relative flex items-center gap-1">
          <TipButton
            tip={detailsOpen ? 'Hide details' : 'Message details'}
            active={detailsOpen}
            onClick={() => setDetailsOpen((open) => !open)}
          >
            {detailsOpen ? (
              <ChevronDown className="h-4 w-4" />
            ) : (
              <Info className="h-4 w-4" />
            )}
          </TipButton>

          <button
            type="button"
            onClick={() => onToggleStar(message.id)}
            data-tip={message.flagged ? 'Unstar message' : 'Star message'}
            className={`tip-btn flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg p-2 transition-colors hover:bg-surface-2 ${
              message.flagged ? 'text-warning' : 'text-text-muted'
            }`}
            aria-label={message.flagged ? 'Unstar message' : 'Star message'}
          >
            <Star
              className="h-4 w-4"
              fill={message.flagged ? 'currentColor' : 'none'}
            />
          </button>

          <button
            type="button"
            onClick={() => onToggleRead(message.id)}
            data-tip={message.seen ? 'Mark as unread' : 'Mark as read'}
            className="tip-btn flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg p-2 text-text-muted transition-colors hover:bg-surface-2 dark:text-text-dim dark:hover:bg-surface-2"
            aria-label={message.seen ? 'Mark as unread' : 'Mark as read'}
          >
            {message.seen ? (
              <Mail className="h-4 w-4" />
            ) : (
              <MailOpen className="h-4 w-4" />
            )}
          </button>

          {/* Move to Folder Picker */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setFolderMenuOpen((p) => !p)}
              data-tip="Move to folder"
              className="tip-btn flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg p-2 text-text-muted transition-colors hover:bg-surface-2 dark:text-text-dim dark:hover:bg-surface-2"
              aria-label="Move to folder"
            >
              <FolderInput className="h-4 w-4" />
            </button>
            {folderMenuOpen && (
              <div className="absolute right-0 top-full z-30 mt-1.5 w-48 rounded-lg border border-rail bg-white py-1.5 shadow-lg dark:border-rail-light dark:bg-surface">
                <div className="px-3 py-1 text-[11px] font-semibold text-text-dim">
                  Move to Folder
                </div>
                {destinations.map((dest) => (
                  <button
                    key={dest.id}
                    type="button"
                    onClick={() => {
                      onMove(message.id, dest.id);
                      setFolderMenuOpen(false);
                    }}
                    className="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-text hover:bg-surface-2 dark:text-text dark:hover:bg-surface-2"
                  >
                    <span className="truncate">{dest.name}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {isTrash && (
            <button
              type="button"
              onClick={() => onRestore(message.id)}
              data-tip="Restore to Inbox"
              className="tip-btn flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg p-2 text-accent transition-colors hover:bg-accent-soft dark:text-accent dark:hover:bg-accent-soft"
              aria-label="Restore to Inbox"
            >
              <RotateCcw className="h-4 w-4" />
            </button>
          )}

          <button
            type="button"
            onClick={() => onDelete(message.id)}
            data-tip={isTrash ? 'Delete permanently' : 'Move to Trash'}
            className="tip-btn flex min-h-[36px] min-w-[36px] items-center justify-center rounded-lg p-2 text-text-muted transition-colors hover:bg-danger-soft hover:text-danger dark:text-text-dim dark:hover:bg-danger-soft dark:hover:text-danger"
            aria-label={isTrash ? 'Delete permanently' : 'Move to Trash'}
          >
            <Trash2 className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Scrollable Message Content */}
      <div className="scroll-area flex-1 overflow-y-auto p-4 sm:p-6">
        <div className="mx-auto max-w-4xl space-y-6 rounded-xl border border-rail bg-white p-5 dark:border-rail dark:bg-surface sm:p-7">
          {/* Subject & Folder */}
          <div className="space-y-2 border-b border-rail pb-5 dark:border-rail">
            <h2 className="text-balance font-display text-xl font-bold tracking-tight text-text sm:text-2xl">
              {message.subject || '(No subject)'}
            </h2>
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-text-muted">
              <span>Folder: {folderTitle(mailboxes, folderKey)}</span>
              {message.junk && (
                <span className="inline-flex items-center gap-1.5 font-medium text-warning">
                  <span aria-hidden="true">·</span>
                  <span>Spam</span>
                </span>
              )}
              {message.flagged && (
                <span className="inline-flex items-center gap-1.5 font-medium text-warning">
                  <span aria-hidden="true">·</span>
                  <span>Starred</span>
                </span>
              )}
            </div>
          </div>

          {/* The full header: the message's own facts, opened from the bar
              above. The id is the store's; this layer carries no
              Message-Id, and the header says nothing it does not have. */}
          {detailsOpen && (
            <dl className="grid grid-cols-1 gap-x-6 gap-y-2.5 rounded-lg border border-rail bg-surface-2 p-4 text-xs sm:grid-cols-2 dark:border-rail dark:bg-canvas">
              <HeaderField
                label="From"
                value={addressList(message.from ? [message.from] : []) || '(undisclosed)'}
              />
              <HeaderField
                label="To"
                value={addressList(message.to) || '(undisclosed)'}
              />
              {message.cc.length > 0 ? (
                <HeaderField label="Cc" value={addressList(message.cc)} />
              ) : null}
              <HeaderField label="Received" value={formatFullTimestamp(message.receivedAt)} />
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
              <HeaderField label="Parts" value={`${message.parts.length} total · ${attachmentParts.length} attached`} />
              <HeaderField label="ID" value={message.id} />
            </dl>
          )}

          {/* Sender Header */}
          <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
            <div className="flex min-w-0 items-center gap-3">
              <SenderAvatar
                email={message.from?.email ?? ''}
                initials={initialsFor(message.from)}
              />
              <div className="min-w-0">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <span className="text-sm font-semibold text-text">
                    {senderName}
                  </span>
                  {message.from && (
                    <span className="truncate font-mono text-xs text-text-muted">
                      &lt;{message.from.email}&gt;
                    </span>
                  )}
                </div>
                <div className="truncate text-xs text-text-muted">
                  To: {addressList(message.to) || '(undisclosed)'}
                  {message.cc.length > 0 ? ` · Cc: ${addressList(message.cc)}` : ''}
                </div>
              </div>
            </div>

            <div className="shrink-0 font-mono text-xs tabular-nums text-text-dim">
              {formatFullTimestamp(message.receivedAt)}
            </div>
          </div>

          {/* Attachment Previews */}
          {attachmentParts.length > 0 && (
            <div className="rounded-xl border border-rail bg-surface-2 dark:border-rail dark:bg-canvas">
              <div className="flex items-baseline justify-between gap-3 px-4 pt-3.5">
                <span className="text-xs font-semibold text-text">
                  {attachmentParts.length} attachment
                  {attachmentParts.length > 1 ? 's' : ''}
                </span>
                <span className="font-mono text-[11px] tabular-nums text-text-dim">
                  {formatBytes(attachmentParts.reduce((total, part) => total + part.size, 0))}
                </span>
              </div>
              <div className="p-4 pt-3">
                <AttachmentGrid messageId={message.id} parts={attachmentParts} />
              </div>
            </div>
          )}

          {/* Body. The email's markup renders in a sandboxed frame; the
              base styles underneath give unstyled text the app's type so
              a bare "<p>Hello</p>" does not fall back to the browser
              default. The frame stays paper-white in both themes —
              email HTML is authored light, and the reader's job is to
              show what was sent, not to re-skin it. */}
          {message.html ? (
            <iframe
              title="Message body"
              sandbox=""
              srcDoc={
                '<!doctype html><html><head><meta charset="utf-8"><style>' +
                'html,body{margin:0;padding:16px 20px;background:#ffffff;color:#1a1c20;' +
                'font-family:ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;' +
                'font-size:15px;line-height:1.6;}' +
                'img{max-width:100%;height:auto;}' +
                'table{border-collapse:collapse;}' +
                'pre{white-space:pre-wrap;word-break:break-word;background:#f4f5f7;padding:12px 14px;border-radius:8px;}' +
                'blockquote{margin:1em 0;padding-left:1em;border-left:3px solid #e5e7eb;color:#4b5563;}' +
                'a{color:#f2611d;}' +
                'hr{border:0;border-top:1px solid #e5e7eb;margin:1.5em 0;}' +
                '</style></head><body>' +
                message.html +
                '</body></html>'
              }
              className="min-h-[420px] w-full rounded-lg border border-rail bg-white"
            />
          ) : (
            <pre className="max-w-[75ch] whitespace-pre-wrap break-words text-sm leading-relaxed text-text">
              {message.text ?? message.preview ?? ''}
            </pre>
          )}
        </div>
      </div>
    </article>
  );
}

/** One row of the full header: the fact's name, and the value the
    message itself carries. */
function HeaderField({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-[10px] font-medium uppercase tracking-wide text-text-dim">
        {label}
      </dt>
      <dd className="mt-0.5 break-words font-mono text-xs text-text-muted">
        {value}
      </dd>
    </div>
  );
}
