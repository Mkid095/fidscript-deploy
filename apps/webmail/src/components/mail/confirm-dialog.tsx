'use client';

import { useRef } from 'react';
import { AlertTriangle, X } from 'lucide-react';

import { Button } from './button';
import { useFocusTrap } from './primitives';

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /** The action destroys: the mark and the copy say so. */
  danger?: boolean;
  /** The action is in flight: both buttons wait for it. */
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * The one centered modal the mail app has: a destructive move asks first.
 *
 * Tab is trapped inside the open panel and Escape routes to cancel, so
 * the background is unreachable while the question is up.
 */
export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  danger = false,
  busy = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  useFocusTrap(open, panelRef, onCancel);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-surface-app/60 p-4 backdrop-blur-[1px] dark:bg-surface-app/80"
      onClick={onCancel}
      role="dialog"
      aria-modal="true"
      aria-labelledby="mail-confirm-title"
    >
      <div
        ref={panelRef}
        className="w-full max-w-md overflow-hidden rounded-card border border-hairline bg-surface-primary shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 border-b border-subtle-line px-5 py-4">
          <div className="flex min-w-0 items-center gap-2.5">
            {danger && (
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-bad-subtle text-bad">
                <AlertTriangle className="h-4 w-4" />
              </div>
            )}
            <h3
              id="mail-confirm-title"
              className="truncate font-display text-sm font-semibold text-ink-strong"
            >
              {title}
            </h3>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="icon-btn"
            aria-label="Close dialog"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="px-5 py-4 text-xs leading-relaxed text-ink-muted sm:text-sm">
          {description}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-subtle-line bg-surface-subtle px-5 py-3 dark:bg-surface-inset">
          <Button variant="secondary" size="sm" onClick={onCancel} disabled={busy}>
            {cancelLabel}
          </Button>
          <Button
            variant={danger ? 'danger' : 'primary'}
            size="sm"
            onClick={onConfirm}
            loading={busy}
          >
            {confirmLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}
