'use client';

import { useEffect, useRef, type ReactNode, type Ref } from 'react';

import { cn } from './cn';

export type CheckStatus = 'pass' | 'fail' | 'warn' | 'unknown';

/* -------------------------------------------------------------------------- */
/* StatusPill — the verified/observed epistemic status, shared across the     */
/* mail surfaces: pass/fail/warn/unknown, each on its own tint.               */
/* -------------------------------------------------------------------------- */

const PILL_TONE: Record<CheckStatus, string> = {
  pass: 'bg-ok-subtle text-ok',
  fail: 'bg-bad-subtle text-bad',
  warn: 'bg-warn-subtle text-warn',
  unknown: 'bg-unknown-subtle text-unknown',
};

const PILL_LABEL: Record<CheckStatus, string> = {
  pass: 'Pass',
  fail: 'Fail',
  warn: 'Warning',
  unknown: 'Unknown',
};

export function StatusPill({
  status,
  label,
  className,
}: {
  status: CheckStatus;
  label?: string;
  className?: string;
}) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide',
        PILL_TONE[status],
        className,
      )}
    >
      <span className="size-1.5 rounded-full bg-current opacity-70" aria-hidden />
      {label ?? PILL_LABEL[status]}
    </span>
  );
}

/* -------------------------------------------------------------------------- */
/* TipButton — an icon-only control that carries a real hover-reveal tooltip  */
/* on the CSS .icon-btn[data-tip] system: no JS portal, and the tooltip also */
/* arrives on keyboard focus, so it stays accessible by construction.        */
/* -------------------------------------------------------------------------- */

interface TipButtonProps {
  tip: string;
  /** Show the bubble under the button instead of above it. */
  tipBelow?: boolean;
  className?: string;
  /** The control is in its on state. */
  active?: boolean;
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
}

export function TipButton({
  tip,
  tipBelow,
  className,
  active,
  children,
  onClick,
  disabled,
}: TipButtonProps) {
  return (
    <button
      type="button"
      data-tip={tip}
      aria-label={tip}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'icon-btn',
        tipBelow && 'icon-tip-below',
        active && 'text-accent!',
        disabled && 'pointer-events-none opacity-40',
        className,
      )}
    >
      {children}
    </button>
  );
}

/* -------------------------------------------------------------------------- */
/* EmptyState — the one consistent treatment for every list that can run     */
/* dry: an icon in a soft disc, one line of what is here, one of what to     */
/* do. No oversized illustrations.                                            */
/* -------------------------------------------------------------------------- */

export function EmptyState({
  icon,
  title,
  hint,
  action,
  className,
}: {
  icon: ReactNode;
  title: string;
  hint?: string;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center gap-3 py-14 text-center',
        className,
      )}
    >
      <div className="flex size-12 items-center justify-center rounded-full bg-surface-subtle text-ink-faint [&>svg]:size-5">
        {icon}
      </div>
      <div className="text-sm font-semibold text-ink">{title}</div>
      {hint ? (
        <p className="max-w-sm text-xs leading-relaxed text-ink-muted">{hint}</p>
      ) : null}
      {action}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Segmented — a small exclusive control: which mode is on is never a        */
/* guess, because the selected segment carries the surface.                  */
/* -------------------------------------------------------------------------- */

export interface SegmentOption<T extends string> {
  value: T;
  label: string;
}

export function Segmented<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  className,
}: {
  options: SegmentOption<T>[];
  value: T;
  onChange: (next: T) => void;
  ariaLabel: string;
  className?: string;
}) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className={cn(
        'inline-flex items-center gap-0.5 rounded-lg bg-surface-subtle p-0.5 dark:bg-surface-rail',
        className,
      )}
    >
      {options.map((opt) => {
        const selected = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            aria-pressed={selected}
            onClick={() => onChange(opt.value)}
            className={cn(
              'rounded-md px-3 py-1.5 text-xs font-semibold transition-colors',
              selected
                ? 'bg-surface-primary text-accent shadow-xs dark:bg-surface-inset'
                : 'text-ink-muted hover:text-ink',
            )}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Toggle — a switch-style boolean with its label, so a settings row reads   */
/* as a real form field instead of an orphaned checkbox.                     */
/* -------------------------------------------------------------------------- */

export function Toggle({
  checked,
  onChange,
  label,
  description,
  disabled,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  description?: string;
  disabled?: boolean;
}) {
  const idRef = useRef(`toggle-${label.replace(/\W+/g, '-').toLowerCase()}`);
  return (
    <label
      htmlFor={idRef.current}
      className={cn(
        'flex items-start justify-between gap-4 rounded-lg border border-subtle-line bg-surface-primary p-3',
        disabled && 'opacity-50',
      )}
    >
      <span className="min-w-0">
        <span className="block text-sm font-medium text-ink">{label}</span>
        {description ? (
          <span className="mt-0.5 block text-xs text-ink-muted">{description}</span>
        ) : null}
      </span>
      <span className="relative inline-flex shrink-0 items-center">
        <input
          id={idRef.current}
          type="checkbox"
          role="switch"
          checked={checked}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked)}
          className="peer sr-only"
        />
        <span
          aria-hidden
          className="h-5 w-9 rounded-full bg-surface-hover transition-colors peer-checked:bg-accent peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent"
        />
        <span
          aria-hidden
          className="absolute left-0.5 top-0.5 size-4 rounded-full bg-white shadow-sm transition-transform peer-checked:translate-x-4"
        />
      </span>
    </label>
  );
}

/* -------------------------------------------------------------------------- */
/* SectionCard — the standard section: an eyebrow and a title over the hair- */
/* line, then the body. The workspace pages keep one visual rhythm.          */
/* -------------------------------------------------------------------------- */

export function SectionCard({
  title,
  eyebrow,
  actions,
  children,
  className,
}: {
  title: string;
  eyebrow?: string;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn('card overflow-hidden', className)}>
      <header className="flex items-center justify-between gap-3 border-b border-subtle-line px-5 py-4">
        <div className="min-w-0">
          {eyebrow ? (
            <div className="text-[11px] font-semibold uppercase tracking-wider text-ink-faint">
              {eyebrow}
            </div>
          ) : null}
          <h2 className="font-display text-base font-bold text-ink-strong">{title}</h2>
        </div>
        {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
      </header>
      <div className="p-5">{children}</div>
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* useFocusTrap — keeps Tab inside an open panel and routes Escape out.      */
/* Confirmed dialogs and the composer's popovers build on it, so the          */
/* background is never reachable by keyboard while a panel owns the screen.  */
/* -------------------------------------------------------------------------- */

export function useFocusTrap(
  active: boolean,
  ref: Ref<HTMLElement | null>,
  onEscape?: () => void,
) {
  useEffect(() => {
    if (!active) return;
    const node = (ref as RefObjectLike).current;
    if (!node) return;

    const focusables = () =>
      Array.from(
        node.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((el) => el.offsetParent !== null);

    focusables()[0]?.focus();

    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape' && onEscape) {
        e.stopPropagation();
        onEscape();
        return;
      }
      if (e.key !== 'Tab') return;
      const items = focusables();
      if (items.length === 0) return;
      const firstEl = items[0];
      const lastEl = items[items.length - 1];
      if (e.shiftKey && document.activeElement === firstEl) {
        e.preventDefault();
        lastEl.focus();
      } else if (!e.shiftKey && document.activeElement === lastEl) {
        e.preventDefault();
        firstEl.focus();
      }
    }

    node.addEventListener('keydown', onKeyDown);
    return () => node.removeEventListener('keydown', onKeyDown);
  }, [active, ref, onEscape]);
}

interface RefObjectLike {
  current: HTMLElement | null;
}
