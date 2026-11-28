'use client';

import * as React from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Loader2,
  MinusCircle,
  XCircle,
} from 'lucide-react';

import type { DeployStatus, HealthState } from '@/lib/design/types';

/**
 * The shared widgets of the FIDSCRIPTUI design, ported to the console.
 *
 * Status and health labels, a copy button, a thin scroll area, and the byte
 * formatter. These are the small pieces every page in the design reaches for.
 */

export function formatBytesFromKb(kb: number): string {
  if (kb >= 1024) {
    return `${(kb / 1024).toFixed(kb >= 10240 ? 0 : 1)} MB`;
  }
  return `${kb} KB`;
}

export function ScrollArea({
  children,
  className = '',
  orientation = 'both',
}: {
  children: React.ReactNode;
  className?: string;
  orientation?: 'vertical' | 'horizontal' | 'both';
}) {
  const overflowClass =
    orientation === 'vertical'
      ? 'overflow-y-auto overflow-x-hidden'
      : orientation === 'horizontal'
        ? 'overflow-x-auto overflow-y-hidden'
        : 'overflow-auto';

  return (
    <div
      className={`${overflowClass} overscroll-contain [scrollbar-width:thin] [scrollbar-color:rgba(161,161,170,0.35)_transparent] dark:[scrollbar-color:rgba(82,82,91,0.55)_transparent] [&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar]:h-1.5 [&::-webkit-scrollbar-track]:bg-transparent [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-zinc-300/80 dark:[&::-webkit-scrollbar-thumb]:bg-zinc-700/80 hover:[&::-webkit-scrollbar-thumb]:bg-zinc-400 dark:hover:[&::-webkit-scrollbar-thumb]:bg-zinc-600 ${className}`}
    >
      {children}
    </div>
  );
}

export function StatusLabel({
  status,
  labelOverride,
}: {
  status: DeployStatus;
  labelOverride?: string;
}) {
  if (status === 'success') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-600 dark:text-emerald-400">
        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
        <span>{labelOverride || 'Success'}</span>
      </span>
    );
  }
  if (status === 'blocked') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-600 dark:text-amber-400">
        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
        <span>{labelOverride || 'Blocked'}</span>
      </span>
    );
  }
  if (status === 'building') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-orange-600 dark:text-orange-400">
        <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
        <span>{labelOverride || 'Building'}</span>
      </span>
    );
  }
  if (status === 'queued') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-500 dark:text-zinc-400">
        <Clock className="h-3.5 w-3.5 shrink-0" />
        <span>{labelOverride || 'Queued'}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-rose-600 dark:text-rose-400">
      <XCircle className="h-3.5 w-3.5 shrink-0" />
      <span>{labelOverride || 'Failed'}</span>
    </span>
  );
}

export function HealthLabel({ state }: { state: HealthState }) {
  if (state === 'Healthy') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-600 dark:text-emerald-400">
        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
        <span>Healthy</span>
      </span>
    );
  }
  if (state === 'Unhealthy') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-rose-600 dark:text-rose-400">
        <XCircle className="h-3.5 w-3.5 shrink-0" />
        <span>Unhealthy</span>
      </span>
    );
  }
  if (state === 'Unknown') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-600 dark:text-amber-400">
        <Clock className="h-3.5 w-3.5 shrink-0" />
        <span>Unknown</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-500 dark:text-zinc-400">
      <MinusCircle className="h-3.5 w-3.5 shrink-0" />
      <span>Not configured</span>
    </span>
  );
}

export function CopyButton({
  value,
  label = 'Copy',
  onCopied,
}: {
  value: string;
  label?: string;
  onCopied?: () => void;
}) {
  const [copied, setCopied] = React.useState(false);

  const handleCopy = () => {
    void navigator.clipboard?.writeText(value);
    setCopied(true);
    onCopied?.();
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <button
      type="button"
      onClick={handleCopy}
      className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-800 transition-colors whitespace-nowrap shrink-0"
    >
      {copied ? (
        <Check className="h-3 w-3 text-emerald-500" />
      ) : (
        <Copy className="h-3 w-3 text-zinc-400" />
      )}
      <span>{copied ? 'Copied' : label}</span>
    </button>
  );
}
