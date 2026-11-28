import Link from 'next/link';

import { ThemeToggle } from '@/components/brand/theme-toggle';

/**
 * The shell the auth screens sit in.
 *
 * The new design's top bar — the mark, the way back to the front door, and
 * the theme switch — over a centred main. The smaller screens wrap
 * themselves in the card; the sign-in screen brings its own split layout.
 */
export default function AuthLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-h-screen flex-col bg-zinc-50 text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100">
      <header className="flex h-16 shrink-0 items-center justify-between gap-4 border-b border-zinc-200 px-6 dark:border-zinc-800/80 lg:px-10">
        <Link
          href="/"
          className="flex items-center gap-2.5 text-sm font-semibold tracking-wider whitespace-nowrap text-zinc-900 uppercase dark:text-zinc-100"
        >
          <span className="flex h-7 w-7 items-center justify-center rounded-md bg-orange-500 font-mono text-xs font-bold text-white">
            FS
          </span>
          <span>Fidscript</span>
        </Link>

        <div className="flex items-center gap-4">
          <Link
            href="/"
            className="text-xs font-medium text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
          >
            Back to website
          </Link>
          <ThemeToggle />
        </div>
      </header>

      <main className="flex flex-1 items-center justify-center px-4 py-10 sm:px-6">
        {children}
      </main>
    </div>
  );
}
