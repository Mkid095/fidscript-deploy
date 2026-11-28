'use client';

import { ChevronDown } from 'lucide-react';
import { useState, type ReactNode } from 'react';

import { CARD, SUB } from './email-design';

/**
 * A section the page can fold away.
 *
 * The important work stays open by default; the things that matter only
 * now and then — the DNS records, the catch-all, the webhooks — start
 * folded, with their state on the header so a glance says whether
 * anything needs attention.
 */
export function EmailCollapsible({
  title,
  hint,
  right,
  defaultOpen = false,
  children,
}: {
  title: string;
  hint?: string;
  /** The state line on the right of the header — "1 domain live" and the like. */
  right?: ReactNode;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <div className={CARD}>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="flex w-full flex-wrap items-center justify-between gap-4 px-6 py-4 text-left"
      >
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            {title}
          </h2>
          {hint ? (
            <p className={`mt-0.5 ${SUB}`}>{hint}</p>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-3">
          {right}
          <ChevronDown
            className={`h-4 w-4 text-zinc-400 transition-transform ${open ? 'rotate-180' : ''}`}
            aria-hidden
          />
        </div>
      </button>
      {open ? <div className="border-t border-zinc-200 px-6 py-4 dark:border-zinc-800/80">{children}</div> : null}
    </div>
  );
}
