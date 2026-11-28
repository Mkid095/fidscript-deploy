/**
 * The shared visual tokens of the email workbench, in the new design
 * language.
 *
 * Every card, input, row and button on the email page draws from these, so
 * the screen reads as one piece instead of nine.
 */

export const CARD =
  'rounded-lg border border-zinc-200 bg-white dark:border-zinc-800/80 dark:bg-zinc-900/40';

export const P = 'p-6';

export const TITLE = 'text-sm font-semibold text-zinc-900 dark:text-zinc-100';

export const SUB = 'text-xs text-zinc-500 dark:text-zinc-400';

export const LABEL = 'block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1.5';

export const INPUT =
  'w-full px-3 py-2 text-xs rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 focus:outline-none focus:ring-2 focus:ring-orange-500/40';

export const INPUT_MONO = 'font-mono';

export const SELECT =
  'w-full px-2.5 py-2 text-xs rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-orange-500/40';

export const BTN =
  'inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-4 py-2 text-xs font-medium transition-colors disabled:opacity-40 disabled:cursor-not-allowed';

export const BTN_PRIMARY = 'bg-orange-500 text-white hover:bg-orange-600';

export const BTN_GHOST =
  'border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-800';

export const BTN_ICON =
  'inline-flex p-1.5 rounded-md border border-zinc-200 dark:border-zinc-800 text-zinc-400 hover:text-rose-600 dark:hover:text-rose-400 transition-colors';

export const DIVIDE = 'divide-y divide-zinc-200 dark:divide-zinc-800/80';

export const EMPTY =
  'px-6 py-8 text-center text-xs text-zinc-500 dark:text-zinc-400';

export const ERROR_BOX =
  'rounded-md border border-rose-500/30 bg-rose-500/5 p-3 text-xs text-rose-600 dark:text-rose-400';

export const OK_BOX = 'rounded-md border border-emerald-500/30 bg-emerald-500/5 p-3';

export const OK_TEXT = 'font-semibold text-emerald-600 dark:text-emerald-400';

export const WARN_BOX =
  'rounded-md border border-amber-500/30 bg-amber-500/5 p-3 text-xs text-amber-700 dark:text-amber-400';

export const MONO = 'font-mono';
