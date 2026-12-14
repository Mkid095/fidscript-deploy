'use client';

import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import DOMPurify from 'dompurify';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  Eraser,
  ImagePlus,
  Italic,
  Link2,
  List,
  ListOrdered,
  Quote,
  Strikethrough,
  Underline,
} from 'lucide-react';

import { cn } from '@/components/mail/cn';

interface RichTextEditorProps {
  initialHtml: string;
  initialText: string;
  /** Bump to re-populate the surface from the initial values. */
  resetSignal: number;
  minHeightClass?: string;
  onChange: (next: { html: string; text: string }) => void;
  onError?: (msg: string) => void;
}

const MAX_INLINE_IMAGE_BYTES = 1_200_000;

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function plainTextToHtml(text: string): string {
  if (!text.trim()) return '';
  return text
    .split('\n')
    .map((line) => (line.trim() ? `<p>${escapeHtml(line)}</p>` : '<p><br></p>'))
    .join('');
}

/* The composer's own sanitise: the sender's bytes leave the machine
   already trimmed to what a mail body needs, no script and no style
   blocks among them. */
function sanitizeEditorHtml(raw: string): string {
  if (typeof window === 'undefined' || !DOMPurify.isSupported) return raw;
  return DOMPurify.sanitize(raw, {
    ALLOWED_TAGS: [
      'p', 'br', 'div', 'span', 'strong', 'b', 'em', 'i', 'u', 's', 'del',
      'ul', 'ol', 'li', 'blockquote', 'pre', 'code', 'a', 'img', 'h1',
      'h2', 'h3', 'hr',
    ],
    ALLOWED_ATTR: ['href', 'src', 'alt', 'title', 'style'],
    FORBID_TAGS: ['script', 'style', 'iframe', 'object', 'embed', 'svg', 'math', 'form'],
    ALLOW_DATA_ATTR: false,
  });
}

/**
 * The body's editor: the app's own rich-text surface.
 *
 * It is the design's mechanism, kept: a contentEditable surface on the
 * document's formatting commands, re-sanitised on every change, and a
 * plain text shadow kept alongside for the wire's text part. What it
 * does not do is invent an editor library: the commands a letter needs
 * are the ones the toolbar shows, and nothing more.
 */
export function RichTextEditor({
  initialHtml,
  initialText,
  resetSignal,
  minHeightClass = 'min-h-[210px]',
  onChange,
  onError,
}: RichTextEditorProps) {
  const editorRef = useRef<HTMLDivElement>(null);
  const imgInputRef = useRef<HTMLInputElement>(null);
  const savedRangeRef = useRef<Range | null>(null);

  const [linkOpen, setLinkOpen] = useState(false);
  const [linkUrl, setLinkUrl] = useState('https://');
  const [linkText, setLinkText] = useState('');

  // Populate the surface whenever a draft or template resets it.
  useEffect(() => {
    const el = editorRef.current;
    if (!el) return;
    const nextMarkup = initialHtml
      ? sanitizeEditorHtml(initialHtml)
      : plainTextToHtml(initialText);
    el.innerHTML = nextMarkup;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetSignal]);

  function emitChange() {
    const el = editorRef.current;
    if (!el) return;
    const cleanHtml = sanitizeEditorHtml(el.innerHTML);
    const plain = (el.innerText || '').replace(/\n{3,}/g, '\n\n').trimEnd();
    onChange({ html: cleanHtml, text: plain });
  }

  function saveSelection() {
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0 && editorRef.current?.contains(sel.anchorNode)) {
      savedRangeRef.current = sel.getRangeAt(0).cloneRange();
    }
  }

  function restoreSelection() {
    const sel = window.getSelection();
    if (!sel) return;
    if (savedRangeRef.current) {
      sel.removeAllRanges();
      sel.addRange(savedRangeRef.current);
    } else {
      editorRef.current?.focus();
    }
  }

  function runCommand(command: string, value?: string) {
    editorRef.current?.focus();
    document.execCommand(command, false, value);
    emitChange();
  }

  function openLinkPrompt() {
    saveSelection();
    setLinkText(window.getSelection()?.toString() || '');
    setLinkUrl('https://');
    setLinkOpen((prev) => !prev);
  }

  function handleInsertLink() {
    const trimmedUrl = linkUrl.trim();
    if (!trimmedUrl) return;
    let safeHref = '';
    try {
      const parsed = new URL(trimmedUrl);
      if (
        parsed.protocol === 'https:' ||
        parsed.protocol === 'http:' ||
        parsed.protocol === 'mailto:'
      ) {
        safeHref = parsed.toString();
      }
    } catch {
      safeHref = '';
    }
    if (!safeHref) {
      onError?.('Please enter a valid http://, https://, or mailto: link.');
      return;
    }
    restoreSelection();
    const label = linkText.trim() || safeHref;
    document.execCommand(
      'insertHTML',
      false,
      `<a href="${escapeHtml(safeHref)}">${escapeHtml(label)}</a>`,
    );
    setLinkOpen(false);
    emitChange();
  }

  async function handleInlineImagePick(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > MAX_INLINE_IMAGE_BYTES) {
      onError?.('Inline images stay under 1.2 MB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result);
      restoreSelection();
      document.execCommand(
        'insertHTML',
        false,
        `<img src="${escapeHtml(dataUrl)}" alt="${escapeHtml(file.name)}" />`,
      );
      emitChange();
    };
    reader.onerror = () => onError?.('The picture could not be read.');
    reader.readAsDataURL(file);
  }

  const toolbarBtn =
    'rounded-md p-1.5 text-ink-muted transition-colors hover:bg-surface-hover/70';

  const toolButton = (
    label: string,
    icon: React.ReactNode,
    action: () => void,
  ) => (
    <button
      key={label}
      type="button"
      onMouseDown={(e) => {
        e.preventDefault();
        action();
      }}
      className={toolbarBtn}
      title={label}
      aria-label={label}
    >
      {icon}
    </button>
  );

  return (
    <div className="flex flex-col rounded-lg border border-hairline/80 bg-surface-primary dark:bg-surface-primary">
      {/* The formatting strip: what a letter needs, grouped by its work. */}
      <div className="relative flex flex-wrap items-center gap-0.5 rounded-t-lg border-b border-hairline bg-surface-subtle/80 px-2.5 py-1.5 dark:bg-surface-primary">
        {toolButton('Bold', <Bold className="h-3.5 w-3.5" />, () => runCommand('bold'))}
        {toolButton('Italic', <Italic className="h-3.5 w-3.5" />, () => runCommand('italic'))}
        {toolButton('Underline', <Underline className="h-3.5 w-3.5" />, () =>
          runCommand('underline'),
        )}
        {toolButton('Strikethrough', <Strikethrough className="h-3.5 w-3.5" />, () =>
          runCommand('strikeThrough'),
        )}
        <span className="mx-1 h-4 w-px bg-hairline" aria-hidden />
        {toolButton('Bulleted list', <List className="h-3.5 w-3.5" />, () =>
          runCommand('insertUnorderedList'),
        )}
        {toolButton('Numbered list', <ListOrdered className="h-3.5 w-3.5" />, () =>
          runCommand('insertOrderedList'),
        )}
        {toolButton('Quote', <Quote className="h-3.5 w-3.5" />, () =>
          runCommand('formatBlock', 'BLOCKQUOTE'),
        )}
        <span className="mx-1 h-4 w-px bg-hairline" aria-hidden />
        {toolButton('Align left', <AlignLeft className="h-3.5 w-3.5" />, () =>
          runCommand('justifyLeft'),
        )}
        {toolButton('Align center', <AlignCenter className="h-3.5 w-3.5" />, () =>
          runCommand('justifyCenter'),
        )}
        {toolButton('Align right', <AlignRight className="h-3.5 w-3.5" />, () =>
          runCommand('justifyRight'),
        )}
        <span className="mx-1 h-4 w-px bg-hairline" aria-hidden />
        <button
          type="button"
          onMouseDown={(e) => {
            e.preventDefault();
            openLinkPrompt();
          }}
          className={cn(toolbarBtn, linkOpen && 'bg-accent-subtle text-accent')}
          title="Insert link"
          aria-label="Insert link"
        >
          <Link2 className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onMouseDown={(e) => {
            e.preventDefault();
            imgInputRef.current?.click();
          }}
          className={toolbarBtn}
          title="Insert picture"
          aria-label="Insert picture"
        >
          <ImagePlus className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onMouseDown={(e) => {
            e.preventDefault();
            runCommand('removeFormat');
          }}
          className={toolbarBtn}
          title="Clear formatting"
          aria-label="Clear formatting"
        >
          <Eraser className="h-3.5 w-3.5" />
        </button>

        <input
          ref={imgInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          className="hidden"
          onChange={(e) => void handleInlineImagePick(e)}
        />

        {linkOpen && (
          <div className="absolute left-2 top-full z-40 mt-1 w-72 rounded-lg border border-hairline bg-surface-primary p-3 shadow-lg dark:border-hairline">
            <div className="field-label">Link address</div>
            <input
              type="text"
              value={linkUrl}
              onChange={(e) => setLinkUrl(e.target.value)}
              placeholder="https://…"
              className="field-input mb-2 text-xs"
            />
            <div className="field-label">Display text</div>
            <input
              type="text"
              value={linkText}
              onChange={(e) => setLinkText(e.target.value)}
              placeholder="What the link says"
              className="field-input text-xs"
            />
            <div className="mt-2.5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setLinkOpen(false)}
                className="rounded-md px-2.5 py-1 text-xs font-medium text-ink-muted hover:bg-surface-hover"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleInsertLink}
                className="rounded-md bg-accent px-2.5 py-1 text-xs font-semibold text-accent-on hover:bg-accent-hover"
              >
                Insert
              </button>
            </div>
          </div>
        )}
      </div>

      {/* The surface itself: the letters live here. */}
      <div
        ref={editorRef}
        contentEditable
        suppressContentEditableWarning
        role="textbox"
        aria-multiline="true"
        aria-label="Message body"
        onInput={emitChange}
        onBlur={emitChange}
        className={cn(
          'overflow-y-auto px-3.5 py-3 text-[13px] leading-relaxed text-ink-strong outline-none dark:text-ink-strong',
          minHeightClass,
          // The lists, the quote, and the pictures, styled in place.
          '[&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 [&_li]:my-0.5 [&_blockquote]:border-l-2 [&_blockquote]:border-hairline [&_blockquote]:pl-3 [&_blockquote]:italic [&_blockquote]:text-ink-muted [&_pre]:whitespace-pre-wrap [&_pre]:rounded-lg [&_pre]:bg-surface-subtle [&_pre]:p-2.5 [&_a]:text-accent [&_a]:underline [&_img]:max-w-full',
        )}
      />
    </div>
  );
}
