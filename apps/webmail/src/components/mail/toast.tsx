'use client';

import { useCallback, useRef, useState, type ReactNode } from 'react';
import { CheckCircle2, Info, X, XCircle } from 'lucide-react';

import { cn } from './cn';

export type ToastKind = 'ok' | 'bad' | 'info';

export interface ToastItem {
  id: number;
  kind: ToastKind;
  title: string;
  body?: string;
}

/**
 * The mail app's one notification channel: a quiet card, bottom-left,
 * that arrives and leaves on its own. It says what just happened, in
 * the app's voice — nothing blinks.
 */
export function useToasts() {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const nextId = useRef(1);

  const push = useCallback((kind: ToastKind, title: string, body?: string) => {
    const id = nextId.current++;
    setToasts((prev) => [...prev.slice(-2), { id, kind, title, body }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4000);
  }, []);

  const dismiss = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  return { toasts, push, dismiss };
}

const KIND_STYLE: Record<ToastKind, { edge: string; icon: ReactNode }> = {
  ok: {
    edge: 'border-l-ok',
    icon: <CheckCircle2 className="h-4 w-4 shrink-0 text-ok" />,
  },
  bad: {
    edge: 'border-l-bad',
    icon: <XCircle className="h-4 w-4 shrink-0 text-bad" />,
  },
  info: {
    edge: 'border-l-accent',
    icon: <Info className="h-4 w-4 shrink-0 text-accent" />,
  },
};

export function ToastShelf({
  toasts,
  onDismiss,
}: {
  toasts: ToastItem[];
  onDismiss: (id: number) => void;
}) {

  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed bottom-5 left-5 z-[80] flex w-80 flex-col gap-2"
    >
      {toasts.map((toast) => {
        const kind = KIND_STYLE[toast.kind];
        return (
          <div
            key={toast.id}
            className={cn(
              'toast-enter pointer-events-auto rounded-card border border-hairline border-l-2 bg-surface-primary p-3 shadow-lg',
              kind.edge,
            )}
          >
            <div className="flex items-start gap-2.5">
              {kind.icon}
              <div className="min-w-0 flex-1">
                <div className="text-xs font-semibold text-ink-strong">{toast.title}</div>
                {toast.body ? (
                  <div className="mt-0.5 text-xs leading-relaxed text-ink-muted">
                    {toast.body}
                  </div>
                ) : null}
              </div>
              <button
                type="button"
                onClick={() => onDismiss(toast.id)}
                className="icon-btn h-6 w-6 shrink-0"
                aria-label="Dismiss notification"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
