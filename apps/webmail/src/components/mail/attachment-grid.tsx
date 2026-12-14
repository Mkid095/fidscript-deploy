'use client';

import { useEffect, useMemo, useRef, useState, type ComponentType } from 'react';
import {
  Download,
  FileAudio,
  FileImage,
  FileSpreadsheet,
  FileText,
  FileType,
  FileVideo,
  Music,
  X,
} from 'lucide-react';

import { cn } from './cn';
import { Button, Spinner } from './button';
import { useFocusTrap } from './primitives';

export interface MailPart {
  partRef: string;
  name: string | null;
  type: string;
  size: number;
}

interface AttachmentGridProps {
  parts: MailPart[];
  /** Plain download links, one per part. */
  partUrl: (partRef: string) => string;
  /** The bytes, for previews and the modal. */
  fetchPart: (partRef: string) => Promise<Blob>;
}

type Kind = 'image' | 'pdf' | 'audio' | 'video' | 'text' | 'other';

function classify(type: string, name: string | null): Kind {
  const t = type.toLowerCase();
  const n = (name ?? '').toLowerCase();
  if (t.startsWith('image/')) return 'image';
  if (t === 'application/pdf' || n.endsWith('.pdf')) return 'pdf';
  if (t.startsWith('audio/')) return 'audio';
  if (t.startsWith('video/')) return 'video';
  if (
    t.startsWith('text/') ||
    ['json', 'application/json', 'application/xml'].includes(t) ||
    /\.(csv|json|txt|md|log|xml)$/.test(n)
  ) {
    return 'text';
  }
  return 'other';
}

const KIND_ICON: Record<Kind, ComponentType<{ className?: string }>> = {
  image: FileImage,
  pdf: FileType,
  audio: FileAudio,
  video: FileVideo,
  text: FileText,
  other: FileText,
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes;
  let unit = 'B';
  for (const next of units) {
    if (value < 1024) break;
    value /= 1024;
    unit = next;
  }
  return `${value.toFixed(value >= 100 ? 0 : 1)} ${unit}`;
}

/**
 * The message's attachments, typed the way the bytes are: images show a
 * real thumbnail, a PDF and media preview in place, text shows its head —
 * and the one thing every tile can always do is fetch its bytes to
 * download. Nothing is rendered from a URL the server did not hand out.
 */
export function AttachmentGrid({ parts, partUrl, fetchPart }: AttachmentGridProps) {
  const [previewing, setPreviewing] = useState<string | null>(null);

  return (
    <div>
      <div className="mb-2.5 text-xs font-semibold text-ink">
        Attachments ({parts.length})
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {parts.map((part) => {
          const kind = classify(part.type, part.name);
          const Icon = KIND_ICON[kind];
          return (
            <button
              key={part.partRef}
              type="button"
              onClick={() => setPreviewing(part.partRef)}
              className={cn(
                'group flex items-center gap-3 rounded-xl border border-hairline/80 bg-surface-primary p-3 text-left transition-colors',
                'hover:border-hairline hover:bg-surface-subtle',
              )}
            >
              <AttachmentThumb part={part} kind={kind} fetchPart={fetchPart} />
              <div className="min-w-0 flex-1">
                <div className="truncate text-xs font-medium text-ink-strong">
                  {part.name ?? 'attachment'}
                </div>
                <div className="mt-0.5 font-mono text-[11px] tabular-nums text-ink-faint">
                  {part.type || 'unknown'} · {formatBytes(part.size)}
                </div>
              </div>
              <div className="hidden shrink-0 items-center gap-1 text-ink-faint sm:flex">
                <Icon className="h-4 w-4" />
              </div>
            </button>
          );
        })}
      </div>

      {previewing !== null ? (
        <AttachmentPreview
          part={parts.find((p) => p.partRef === previewing)!}
          partUrl={partUrl(previewing)}
          fetchPart={fetchPart}
          onClose={() => setPreviewing(null)}
        />
      ) : null}
    </div>
  );
}

/* The tile's face: a thumbnail for images, a type tile for the rest. */
function AttachmentThumb({
  part,
  kind,
  fetchPart,
}: {
  part: MailPart;
  kind: Kind;
  fetchPart: (ref: string) => Promise<Blob>;
}) {
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    let revoked: string | null = null;
    let cancelled = false;
    if (kind !== 'image') {
      setUrl(null);
      return;
    }
    fetchPart(part.partRef)
      .then((blob) => {
        if (cancelled) return;
        revoked = URL.createObjectURL(blob);
        setUrl(revoked);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      if (revoked) URL.revokeObjectURL(revoked);
    };
  }, [part.partRef, kind, fetchPart]);

  if (kind === 'image') {
    return url ? (
      <img
        src={url}
        alt=""
        className="h-14 w-14 shrink-0 rounded-lg border border-hairline object-cover"
      />
    ) : (
      <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-lg bg-surface-subtle text-ink-faint">
        <FileImage className="h-5 w-5" />
      </div>
    );
  }

  const Icon = KIND_ICON[kind];
  const tone =
    kind === 'pdf'
      ? 'bg-bad-subtle text-bad'
      : kind === 'audio'
        ? 'bg-accent-subtle text-accent'
        : kind === 'video'
          ? 'bg-info-soft text-info'
          : kind === 'text'
            ? 'bg-ok-subtle text-ok'
            : 'bg-surface-subtle text-ink-muted';

  return (
    <div
      className={cn(
        'flex h-14 w-14 shrink-0 items-center justify-center rounded-lg',
        tone,
      )}
    >
      <Icon className="h-5 w-5" />
    </div>
  );
}

/* The full preview: the bytes the server handed out, nothing more. */
function AttachmentPreview({
  part,
  partUrl,
  fetchPart,
  onClose,
}: {
  part: MailPart;
  partUrl: string;
  fetchPart: (ref: string) => Promise<Blob>;
  onClose: () => void;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  useFocusTrap(true, panelRef, onClose);

  const kind = classify(part.type, part.name);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let revoked: string | null = null;
    let cancelled = false;
    setBlobUrl(null);
    setError(null);
    fetchPart(part.partRef)
      .then((blob) => {
        if (cancelled) return;
        revoked = URL.createObjectURL(blob);
        setBlobUrl(revoked);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'The bytes could not be read.');
      });
    return () => {
      cancelled = true;
      if (revoked) URL.revokeObjectURL(revoked);
    };
  }, [part.partRef, fetchPart]);

  const body = useMemo(() => {
    if (error) {
      return (
        <p className="px-6 py-10 text-center text-xs font-medium text-bad">{error}</p>
      );
    }
    if (!blobUrl) {
      return (
        <div className="flex items-center justify-center px-6 py-14 text-ink-faint">
          <Spinner className="h-5 w-5" />
        </div>
      );
    }
    switch (kind) {
      case 'image':
        return <img src={blobUrl} alt={part.name ?? 'attachment'} className="max-h-[70vh] w-auto" />;
      case 'pdf':
        return <iframe src={`${blobUrl}#toolbar=0`} title="PDF preview" className="h-[70vh] w-full" />;
      case 'video':
        return <video src={blobUrl} controls className="max-h-[70vh] w-full" />;
      case 'audio':
        return (
          <div className="flex flex-col items-center gap-4 px-6 py-14">
            <div className="flex h-16 w-16 items-center justify-center rounded-full bg-accent-subtle text-accent">
              <Music className="h-7 w-7" />
            </div>
            <audio src={blobUrl} controls className="w-full max-w-md" />
          </div>
        );
      case 'text':
        return (
          <pre className="max-h-[70vh] overflow-auto whitespace-pre-wrap p-4 font-mono text-xs leading-relaxed text-ink">
            <TextPeek url={blobUrl} />
          </pre>
        );
      default:
        return (
          <div className="flex flex-col items-center gap-3 px-6 py-14 text-center">
            <FileSpreadsheet className="h-8 w-8 text-ink-faint" />
            <p className="max-w-xs text-xs text-ink-muted">
              This file type has no in-place preview. The download fetches the bytes directly.
            </p>
          </div>
        );
    }
  }, [blobUrl, error, kind, part.name]);

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-surface-app/70 p-4 backdrop-blur-[1px] dark:bg-surface-app/85"
      role="dialog"
      aria-modal="true"
      aria-label={`Preview of ${part.name ?? 'attachment'}`}
      onClick={onClose}
    >
      <div
        ref={panelRef}
        className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-card border border-hairline bg-surface-primary shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 border-b border-subtle-line px-4 py-3">
          <div className="min-w-0">
            <div className="truncate text-xs font-semibold text-ink-strong">
              {part.name ?? 'attachment'}
            </div>
            <div className="font-mono text-[11px] tabular-nums text-ink-faint">
              {part.type || 'unknown type'} · {formatBytes(part.size)}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <a
              href={partUrl}
              download={part.name ?? 'attachment'}
              className="inline-flex min-h-[34px] items-center gap-1.5 rounded-lg bg-accent px-3 text-xs font-semibold text-accent-on transition-colors hover:bg-accent-hover"
            >
              <Download className="h-3.5 w-3.5" />
              Download
            </a>
            <button
              type="button"
              onClick={onClose}
              className="icon-btn"
              aria-label="Close preview"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
        <div className="min-h-[120px] flex-1 overflow-auto bg-surface-subtle dark:bg-surface-inset">
          {body}
        </div>
      </div>
    </div>
  );
}

/* Text files: the head of the bytes, read in place. */
function TextPeek({ url }: { url: string }) {
  const [text, setText] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(url)
      .then((res) => res.text())
      .then((body) => {
        if (!cancelled) setText(body.slice(0, 20_000));
      })
      .catch(() => {
        if (!cancelled) setText('(the text could not be read)');
      });
    return () => {
      cancelled = true;
    };
  }, [url]);

  if (text === null) return null;
  return text;
}
