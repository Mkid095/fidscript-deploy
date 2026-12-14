'use client';

import { useEffect, useRef, useState, type FormEvent, type DragEvent } from 'react';
import {
  Clock,
  FileText,
  Film,
  ImagePlus,
  ImageIcon,
  Maximize2,
  Minimize2,
  Music,
  Paperclip,
  Stamp,
  Trash2,
  X,
  Check,
  Send,
} from 'lucide-react';

import { Button } from '@/components/mail/button';
import { cn } from '@/components/mail/cn';
import { fetchPart, getSettings, listAddressBook, MailboxApiError, uploadAttachment } from '@/lib/mailbox/api';
import type {
  ComposeInitial,
  Identity,
  MailContact,
} from '@/lib/mailbox/types';

import { RecipientInput } from './recipient-input';
import { RichTextEditor } from './rich-text-editor';

export interface ComposeAttachment {
  blobId: string;
  filename: string;
  contentType: string;
  size: number;
}

export interface ComposePayload {
  /** The saved draft being edited; the app retires it after a send. */
  draftId?: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  text: string;
  /** An HTML body to send alongside the text. */
  html?: string;
  identityId: string | null;
  attachments: ComposeAttachment[];
}

export type ComposeTarget = 'send' | 'draft';

interface ComposeModalProps {
  identities: Identity[];
  initial: ComposeInitial | null;
  onClose: () => void;
  /** Sends or saves; a draft save answers with the (possibly new) id. */
  onSubmit: (
    payload: ComposePayload,
    target: ComposeTarget,
  ) => Promise<{ draftId?: string; suppressed?: string[] }>;
}

interface LocalAttachment extends ComposeAttachment {
  /** A local object URL for a freshly uploaded file; null for prefill. */
  previewUrl: string | null;
  /** Prefilled from a draft being edited: it rides along, it does not go. */
  locked: boolean;
}

const MAX_ATTACHMENTS = 8;
const MAX_ATTACHMENT_BYTES = 6_000_000;
const AUTOSAVE_MS = 10_000;

// The picture-in-signature marker the settings view writes. The stored
// block points at the picture's public URL, but that only renders where
// the client will load remote images — so before sending we inline the
// picture as a data: URI and the message carries its own face.
const AVATAR_OPEN = '<!-- fidscript:avatar -->';

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result);
      resolve(dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl);
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

async function embedAvatarInline(html: string, email?: string): Promise<string> {
  const start = html.indexOf(AVATAR_OPEN);
  if (start === -1) return html;
  const src = email
    ? `/api/avatar?email=${encodeURIComponent(email.toLowerCase())}`
    : '/api/avatar';
  let response: Response;
  try {
    response = await fetch(src);
  } catch {
    return html;
  }
  if (!response.ok) return html;
  const blob = await response.blob();
  const b64 = await blobToBase64(blob);
  const uri = `data:${blob.type || 'image/png'};base64,${b64}`;
  const end = html.indexOf('<!-- /fidscript:avatar -->', start);
  const blockEnd = end === -1 ? html.length : end + '<!-- /fidscript:avatar -->'.length;
  const block = html
    .slice(start, blockEnd)
    .replace(/(<img\b[^>]*\ssrc=")[^"]*(")/, `$1${uri}$2`);
  return html.slice(0, start) + block + html.slice(blockEnd);
}

function kindIcon(type: string) {
  if (type.startsWith('image/')) return ImageIcon;
  if (type === 'application/pdf') return FileText;
  if (type.startsWith('audio/')) return Music;
  if (type.startsWith('video/')) return Film;
  return FileText;
}

/**
 * The composer: a window docked in the corner of the mail app, not a
 * backdrop-blanked modal.
 *
 * The reference design's one idea, kept: writing a letter must never
 * block reading mail. The window docks bottom-right, minimizes to a
 * bar, and expands to the full reading room; on the phone it takes the
 * screen, because that is where the thumb lives. The body is the
 * rich-text surface, the recipients are chips with the book's people
 * underneath them, and a draft saves itself every few seconds while it
 * is being written — the honest way, against the real endpoint, saying
 * what it does and does not keep.
 */
export function ComposeModal({
  identities,
  initial,
  onClose,
  onSubmit,
}: ComposeModalProps) {
  const draftId = initial?.draftId;
  const from = initial?.mode === 'draft' ? identities[0]?.id ?? null : null;

  const [identity, setIdentity] = useState<string>(
    from ?? (identities.length === 1 ? identities[0].id : ''),
  );
  const [to, setTo] = useState(initial?.to ?? '');
  const [cc, setCc] = useState(initial?.cc ?? '');
  const [bcc, setBcc] = useState('');
  const [subject, setSubject] = useState(initial?.subject ?? '');
  const [html, setHtml] = useState(initial?.html ?? '');
  const [text, setText] = useState(initial?.text ?? '');
  const [resetSignal, setResetSignal] = useState(0);
  const [attachments, setAttachments] = useState<LocalAttachment[]>(() =>
    (initial?.attachments ?? []).map((attachment) => ({
      ...attachment,
      previewUrl: null,
      locked: true,
    })),
  );
  const [ccOpen, setCcOpen] = useState(false);
  const [bccOpen, setBccOpen] = useState(false);
  const [mode, setMode] = useState<'normal' | 'minimized' | 'expanded'>('normal');
  const [dirty, setDirty] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [contacts, setContacts] = useState<MailContact[]>([]);
  const [showSignature, setShowSignature] = useState(false);
  const previewUrlsRef = useRef<string[]>([]);
  const attachInputRef = useRef<HTMLInputElement>(null);

  const activeIdentity = identities.find((item) => item.id === identity) ?? identities[0] ?? null;
  const signatureHtml = activeIdentity?.signatureHtml ?? '';

  // The book, once, for the recipient autocomplete: the people the
  // account actually mails with, derived from the mail itself.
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

  // The history: addresses already in the field, for the rest of the
  // suggestions.
  const history = [to, cc, bcc].flatMap((value) =>
    value
      .split(/[,;\n]/)
      .map((address) => address.trim())
      .filter(Boolean),
  );

  function markDirty() {
    setDirty(true);
  }

  function revokePreviews() {
    for (const url of previewUrlsRef.current) URL.revokeObjectURL(url);
    previewUrlsRef.current = [];
  }

  // Cmd/Ctrl+Enter sends, the way the design says a letter leaves. The
  // listener is registered once and reads the latest handler through a
  // ref, so it never acts on a stale body.
  const handleSendRef = useRef<() => void>(() => {});
  handleSendRef.current = () => void handleSend();

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        handleSendRef.current();
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  async function processFiles(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return;
    setError('');
    setUploading(true);
    try {
      for (const file of Array.from(fileList)) {
        if (attachments.length >= MAX_ATTACHMENTS) {
          setError(`Maximum ${MAX_ATTACHMENTS} attachments per email.`);
          break;
        }
        if (file.size > MAX_ATTACHMENT_BYTES) {
          setError(`"${file.name}" exceeds the 6 MB attachment limit.`);
          continue;
        }
        const uploaded = await uploadAttachment(file);
        const attachment = uploaded.attachments[0];
        if (!attachment) continue;
        const previewUrl = attachment.contentType.startsWith('image/')
          ? URL.createObjectURL(file)
          : null;
        if (previewUrl) previewUrlsRef.current.push(previewUrl);
        setAttachments((prev) => [
          ...prev,
          { ...attachment, previewUrl, locked: false },
        ]);
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'An attachment could not be read.',
      );
    } finally {
      setUploading(false);
    }
  }

  function handleDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setIsDragging(false);
    void processFiles(e.dataTransfer.files);
  }

  function removeAttachment(index: number) {
    setAttachments((prev) => {
      const item = prev[index];
      if (item?.previewUrl && !item.locked) {
        URL.revokeObjectURL(item.previewUrl);
        previewUrlsRef.current = previewUrlsRef.current.filter((u) => u !== item.previewUrl);
      }
      return prev.filter((_, i) => i !== index);
    });
  }

  function parseAddresses(value: string): string[] {
    return value
      .split(/[,;\s]+/)
      .map((entry) => entry.trim())
      .filter(Boolean);
  }

  /**
   * The bodies that actually go out: the rich-text surface's shadow,
   * with the identity's HTML signature appended on top — JMAP
   * submission does not append signatures itself. A mailbox with no
   * signature stays exactly what was written.
   */
  function buildOutboundHtml(signature: string): string | undefined {
    const body = html || text;
    if (!body && !signature) return undefined;
    const merged = signature ? `${body || ''}\n${signature}` : body;
    return merged || undefined;
  }

  async function buildPayload(target: ComposeTarget): Promise<ComposePayload> {
    const toAddresses = parseAddresses(to);
    if (target === 'send' && toAddresses.length === 0) {
      throw new Error('Enter at least one recipient in To.');
    }
    // The signature may have been edited in Settings this very session;
    // the prop copy is a page-load snapshot, so the current one is the
    // source of truth for what rides out with the message.
    let signature = activeIdentity?.signatureHtml ?? '';
    try {
      const fresh = await getSettings();
      const id =
        fresh.identities.find((i) => i.id === identity) ??
        fresh.identities.find((i) => i.isDefault) ??
        fresh.identities[0];
      signature = id?.signatureHtml ?? signature;
    } catch {
      /* keep the snapshot */
    }

    const outboundHtml = buildOutboundHtml(signature);
    const finalHtml =
      target === 'send' && outboundHtml
        ? await embedAvatarInline(outboundHtml, activeIdentity?.email)
        : outboundHtml;

    return {
      draftId,
      to: toAddresses,
      cc: parseAddresses(cc),
      bcc: parseAddresses(bcc),
      subject: subject.trim(),
      text,
      html: finalHtml,
      identityId: identity || null,
      attachments: attachments.map(
        ({ blobId, filename, contentType, size }) => ({
          blobId,
          filename,
          contentType,
          size,
        }),
      ),
    };
  }

  async function handleSend() {
    setError('');
    setNotice('');
    setSubmitting(true);
    try {
      const payload = await buildPayload('send');
      const result = await onSubmit(payload, 'send');
      if (result.suppressed && result.suppressed.length > 0) {
        setNotice(
          `Sent, but ${result.suppressed.length} recipient${
            result.suppressed.length > 1 ? 's were' : ' was'
          } suppressed: ${result.suppressed.join(', ')}.`,
        );
      } else {
        revokePreviews();
        onClose();
        return;
      }
      setDirty(false);
    } catch (err) {
      if (err instanceof MailboxApiError && err.status === 429) {
        setError(
          'Sending was blocked by the volume guard while this mailbox warms up. ' +
            err.message,
        );
      } else {
        setError(err instanceof Error ? err.message : 'The message could not be sent.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function saveDraft(): Promise<string | null> {
    setError('');
    setSaving(true);
    try {
      const payload = await buildPayload('draft');
      const res = await onSubmit(payload, 'draft');
      if (res.draftId) {
        // The draft now exists on the wire; subsequent autosaves update it.
        setSavedAt(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
      }
      return res.draftId ?? null;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The draft could not be saved.');
      return null;
    } finally {
      setSaving(false);
    }
  }

  // The autosave: every few seconds, a dirty letter saves itself. It
  // says what it kept — the draft's to/subject/bodies — and says, in
  // the status line, that it did.
  useEffect(() => {
    if (!dirty) return;
    const timer = window.setInterval(() => {
      void saveDraft().then((id) => {
        if (id) setDirty(false);
      });
    }, AUTOSAVE_MS);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dirty, to, cc, bcc, subject, html, text, attachments.length]);

  function requestClose() {
    if (confirmDiscard) {
      revokePreviews();
      onClose();
      return;
    }
    if (dirty && (html || text || to || subject)) {
      setConfirmDiscard(true);
      return;
    }
    revokePreviews();
    onClose();
  }

  // The one-line status: what the draft keeps, and when it last did.
  const statusLine = saving ? (
    'Saving…'
  ) : savedAt ? (
    <span className="inline-flex items-center gap-1 text-ok">
      <Check className="h-3 w-3" />
      Draft saved {savedAt}
    </span>
  ) : null;

  /* ── The dock bar: the minimized window. ── */
  if (mode === 'minimized') {
    return (
      <div className="fixed bottom-0 right-4 z-50 w-72 max-w-[calc(100vw-2rem)] overflow-hidden rounded-t-xl border border-b-0 border-hairline bg-surface-primary shadow-xl dark:border-hairline">
        <div className="flex items-center gap-2.5 px-4 py-3">
          <Stamp className="h-4 w-4 shrink-0 text-accent" />
          <span className="min-w-0 flex-1 truncate text-xs font-medium text-ink-strong">
            {subject || (initial?.mode ? `Editing: ${initial.subject}` : 'New Message')}
          </span>
          <button
            type="button"
            onClick={() => setMode('normal')}
            className="icon-btn h-7 w-7"
            aria-label="Restore the composer"
          >
            <Maximize2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={requestClose}
            className="icon-btn h-7 w-7"
            aria-label="Close the composer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    );
  }

  const isMobile = typeof window !== 'undefined' && window.innerWidth < 768;

  return (
    <div
      className={cn(
        'fixed z-50 flex flex-col overflow-hidden border border-hairline bg-surface-primary shadow-2xl dark:border-hairline',
        isMobile
          ? 'inset-0 w-full'
          : mode === 'expanded'
            ? 'inset-4 m-auto h-[90vh] w-[min(64rem,calc(100vw-2rem))]'
            : 'bottom-0 right-5 h-[620px] max-h-[86vh] w-[600px] rounded-t-xl',
      )}
      role="dialog"
      aria-modal="true"
      aria-label="Compose message"
    >
      {/* The title bar: the letter's name, its save state, its shape. */}
      <div className="flex shrink-0 items-center gap-2 border-b border-subtle-line px-4 py-2.5">
        <span className="min-w-0 flex-1 truncate text-xs font-semibold text-ink-strong">
          {subject || (initial?.mode === 'draft' ? 'Saved draft' : 'New Message')}
        </span>
        <span className="shrink-0 text-[11px] text-ink-faint">{statusLine}</span>
        <button
          type="button"
          onClick={() => setMode('minimized')}
          className="icon-btn hidden h-7 w-7 md:inline-flex"
          aria-label="Minimize the composer"
          data-tip="Minimize"
        >
          <Minimize2 className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() => setMode(mode === 'expanded' ? 'normal' : 'expanded')}
          className="icon-btn hidden h-7 w-7 md:inline-flex"
          aria-label={mode === 'expanded' ? 'Restore the composer' : 'Expand the composer'}
          data-tip={mode === 'expanded' ? 'Restore' : 'Expand'}
        >
          {mode === 'expanded' ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
        </button>
        <button
          type="button"
          onClick={requestClose}
          className="icon-btn h-7 w-7"
          aria-label="Close the composer"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* The letter itself, with the drag-and-drop edge around it. */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={handleDrop}
        className={cn(
          'flex min-h-0 flex-1 flex-col overflow-y-auto',
          isDragging && 'outline-2 outline-offset-[-4px] outline-accent',
        )}
      >
        {/* From, when the account carries more than one face. */}
        {identities.length > 1 && (
          <div className="flex items-center gap-2 border-b border-subtle-line px-4 py-2">
            <span className="w-10 shrink-0 text-right text-xs font-medium text-ink-faint">
              From
            </span>
            <select
              value={identity}
              onChange={(e) => setIdentity(e.target.value)}
              className="min-w-0 flex-1 rounded-md border border-hairline bg-surface-primary px-2 py-1.5 text-xs text-ink dark:bg-surface-primary"
              aria-label="Send as"
            >
              {identities.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name || item.email} ({item.email})
                </option>
              ))}
            </select>
          </div>
        )}

        {/* The rows: To, +Cc +Bcc, Subject — Gmail's own grammar. */}
        <div className="border-b border-subtle-line px-4">
          <div className="flex items-center gap-2 py-1.5">
            <span className="w-10 shrink-0 text-right text-xs font-medium text-ink-faint">
              To
            </span>
            <div className="min-w-0 flex-1">
              <RecipientInput
                label="Recipients"
                value={to}
                onChange={(next) => {
                  setTo(next);
                  markDirty();
                }}
                contacts={contacts}
                history={history}
                placeholder="Add recipients"
                autoFocus={mode === 'normal' && !isMobile}
              />
            </div>
            <button
              type="button"
              onClick={() => setCcOpen((open) => !open)}
              className="shrink-0 text-xs font-medium text-ink-muted transition-colors hover:text-accent"
            >
              + Cc
            </button>
            <button
              type="button"
              onClick={() => setBccOpen((open) => !open)}
              className="shrink-0 text-xs font-medium text-ink-muted transition-colors hover:text-accent"
            >
              + Bcc
            </button>
          </div>
          {ccOpen && (
            <div className="flex items-center gap-2 pb-1.5">
              <span className="w-10 shrink-0 text-right text-xs font-medium text-ink-faint">
                Cc
              </span>
              <div className="min-w-0 flex-1">
                <RecipientInput
                  label="Cc recipients"
                  value={cc}
                  onChange={(next) => {
                    setCc(next);
                    markDirty();
                  }}
                  contacts={contacts}
                  history={history}
                />
              </div>
            </div>
          )}
          {bccOpen && (
            <div className="flex items-center gap-2 pb-1.5">
              <span className="w-10 shrink-0 text-right text-xs font-medium text-ink-faint">
                Bcc
              </span>
              <div className="min-w-0 flex-1">
                <RecipientInput
                  label="Bcc recipients"
                  value={bcc}
                  onChange={setBcc}
                  contacts={contacts}
                  history={history}
                />
              </div>
            </div>
          )}
          <div className="flex items-center gap-2 py-1.5">
            <span className="w-10 shrink-0 text-right text-xs font-medium text-ink-faint">
              Subj
            </span>
            <input
              type="text"
              value={subject}
              onChange={(e) => {
                setSubject(e.target.value);
                markDirty();
              }}
              placeholder="Subject"
              aria-label="Subject"
              className="min-w-0 flex-1 bg-transparent py-1.5 text-sm text-ink-strong outline-none placeholder:text-ink-faint"
            />
          </div>
        </div>

        {/* The letterhead row: the signature's switch and its stamp. */}
        <div className="flex items-center justify-between gap-2 border-b border-subtle-line px-4 py-2">
          <label className="flex cursor-pointer items-center gap-2 text-xs text-ink-muted">
            <input
              type="checkbox"
              checked={showSignature}
              onChange={(e) => setShowSignature(e.target.checked)}
              className="h-3.5 w-3.5 accent-accent"
            />
            <Stamp className="h-3.5 w-3.5 text-accent" />
            Signature
          </label>
          <span className="inline-flex items-center gap-1 text-[11px] text-ink-faint">
            <Clock className="h-3 w-3" />
            Autosaves every 10s
          </span>
        </div>

        {/* The body: one rich surface, the letter's own type. */}
        <div className="min-h-0 flex-1 px-4 py-3">
          <RichTextEditor
            key={resetSignal}
            initialHtml={html}
            initialText={text}
            resetSignal={resetSignal}
            onChange={(next) => {
              setHtml(next.html);
              setText(next.text);
              markDirty();
            }}
          />
          {showSignature && signatureHtml && (
            <button
              type="button"
              onClick={() => {
                setHtml((prev) => (prev ? `${prev}\n${signatureHtml}` : signatureHtml));
                setResetSignal((signal) => signal + 1);
                markDirty();
              }}
              className="mt-2 inline-flex items-center gap-1.5 rounded-md border border-hairline px-2.5 py-1 text-[11px] font-medium text-ink-muted transition-colors hover:text-accent"
            >
              <Stamp className="h-3 w-3" />
              Insert signature
            </button>
          )}
        </div>

        {/* The attachment chips, the tray the drag-and-drop feeds. */}
        {attachments.length > 0 && (
          <div className="px-4 pb-2">
            <div className="flex flex-wrap gap-2">
              {attachments.map((attachment, index) => {
                const Icon = kindIcon(attachment.contentType);
                return (
                  <span
                    key={`${attachment.blobId}-${index}`}
                    className="inline-flex max-w-[220px] items-center gap-2 rounded-lg border border-hairline bg-surface-subtle/60 px-2.5 py-1.5 text-xs dark:bg-surface-inset"
                  >
                    {attachment.previewUrl ? (
                      <img
                        src={attachment.previewUrl}
                        alt=""
                        className="h-8 w-8 shrink-0 rounded object-cover"
                      />
                    ) : (
                      <Icon className="h-4 w-4 shrink-0 text-accent" />
                    )}
                    <span className="min-w-0 truncate text-ink">
                      {attachment.filename}
                    </span>
                    {!attachment.locked && (
                      <button
                        type="button"
                        onClick={() => removeAttachment(index)}
                        className="shrink-0 text-ink-faint hover:text-bad"
                        aria-label={`Remove ${attachment.filename}`}
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </span>
                );
              })}
            </div>
          </div>
        )}

        {/* The send row. */}
        <div className="mt-auto flex items-center gap-2 border-t border-subtle-line px-4 py-3">
          <Button variant="primary" size="sm" loading={submitting} onClick={() => void handleSend()}>
            <Send className="h-3.5 w-3.5" />
            Send
          </Button>
          <Button
            variant="secondary"
            size="sm"
            loading={saving}
            onClick={() => void saveDraft().then(() => setConfirmDiscard(false))}
          >
            Save draft
          </Button>
          <button
            type="button"
            onClick={() => attachInputRef.current?.click()}
            className="icon-btn"
            aria-label="Add attachments"
            data-tip="Attach"
          >
            <Paperclip className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => setConfirmDiscard(true)}
            className="icon-btn hover:text-bad!"
            aria-label="Discard"
            data-tip="Discard"
          >
            <Trash2 className="h-4 w-4" />
          </button>
          <input
            ref={attachInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              void processFiles(e.target.files);
              e.target.value = '';
            }}
          />
          <div className="ml-auto flex flex-col items-end gap-1">
            {notice && (
              <span className="max-w-[280px] rounded-md bg-warn-subtle px-2 py-1 text-[11px] text-warn">
                {notice}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* The discard question, on its own: keep, save, or let go. */}
      {confirmDiscard && (
        <div
          className="absolute inset-0 z-10 flex items-center justify-center bg-surface-app/70 p-6 backdrop-blur-[1px] dark:bg-surface-app/85"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-sm rounded-card border border-hairline bg-surface-primary p-5 shadow-xl dark:border-hairline">
            <h3 className="font-display text-sm font-semibold text-ink-strong">
              Discard this message?
            </h3>
            <p className="mt-1.5 text-xs leading-relaxed text-ink-muted">
              It has not been sent or saved. Saving keeps it as a draft;
              discarding lets it go.
            </p>
            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  revokePreviews();
                  onClose();
                }}
              >
                Discard
              </Button>
              <Button
                variant="secondary"
                size="sm"
                loading={saving}
                onClick={() => {
                  void saveDraft().then(() => {
                    revokePreviews();
                    onClose();
                  });
                }}
              >
                Save draft
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={() => setConfirmDiscard(false)}
              >
                Keep writing
              </Button>
            </div>
          </div>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="border-t border-bad-subtle bg-bad-subtle px-4 py-2 text-xs font-medium text-bad"
        >
          {error}
        </div>
      )}
    </div>
  );
}
