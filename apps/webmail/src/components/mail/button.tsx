'use client';

import type { ButtonHTMLAttributes, ReactNode } from 'react';

import { cn } from './cn';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'accentOutline';
export type ButtonSize = 'xs' | 'sm' | 'md' | 'icon';

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** A spinner replaces the label while the action is in flight. */
  loading?: boolean;
  children: ReactNode;
}

/* The mail application's one button: token-driven variants on the shared
   control scale (36/34/30px), so every screen composes from the same
   rhythm instead of ad-hoc min-h values. */
const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary:
    'bg-accent hover:bg-accent-hover text-accent-on border border-transparent shadow-xs',
  secondary:
    'bg-surface-primary hover:bg-surface-subtle text-ink border border-hairline',
  ghost:
    'bg-transparent hover:bg-surface-hover text-ink-muted hover:text-ink border border-transparent',
  danger: 'bg-bad-subtle hover:brightness-95 text-bad border border-transparent',
  accentOutline: 'bg-accent-subtle hover:brightness-95 text-accent border border-accent/25',
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  xs: 'px-2.5 rounded-lg text-xs min-h-[30px]',
  sm: 'px-3 rounded-lg text-xs min-h-[34px]',
  md: 'px-4 rounded-lg text-sm min-h-[36px]',
  icon: 'rounded-lg min-h-[36px] min-w-[36px] justify-center px-2',
};

export function Button({
  variant = 'secondary',
  size = 'sm',
  loading = false,
  className = '',
  type = 'button',
  children,
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      disabled={rest.disabled || loading}
      className={cn(
        'inline-flex cursor-pointer shrink-0 items-center gap-1.5 whitespace-nowrap font-semibold transition-colors duration-150 disabled:pointer-events-none disabled:opacity-50',
        VARIANT_CLASSES[variant],
        SIZE_CLASSES[size],
        className,
      )}
      {...rest}
    >
      {loading ? <Spinner className="h-3.5 w-3.5" /> : null}
      {children}
    </button>
  );
}

/** The in-flight mark, one size, one colour. */
export function Spinner({ className = '' }: { className?: string }) {
  return (
    <svg
      className={cn('animate-spin', className)}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3" opacity="0.25" />
      <path
        d="M22 12a10 10 0 0 0-10-10"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
      />
    </svg>
  );
}
