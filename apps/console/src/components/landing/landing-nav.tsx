import Link from 'next/link';

/**
 * The front door's navigation.
 *
 * The three-zone top bar the new landing uses — brand, a short set of
 * links, and the way in — so the guide pages sit in the same design.
 */
export function LandingNav() {
  return (
    <header className="sticky top-0 z-50 h-16 shrink-0 border-b border-zinc-200 bg-white/85 backdrop-blur-xs dark:border-zinc-800/80 dark:bg-zinc-950/85">
      <nav className="mx-auto flex h-full max-w-7xl items-center justify-between gap-8 px-6 lg:px-10">
        <Link
          href="/"
          className="flex items-center gap-2.5 text-sm font-semibold tracking-wider whitespace-nowrap text-zinc-900 uppercase dark:text-zinc-100"
        >
          <span className="flex h-7 w-7 items-center justify-center rounded-md bg-orange-500 font-mono text-xs font-bold text-white">
            FS
          </span>
          <span>Fidscript</span>
        </Link>

        <div className="flex items-center gap-1">
          <Link
            href="/docs"
            className="rounded-md px-3 py-1.5 text-sm text-zinc-600 transition hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
          >
            Docs
          </Link>
          <a
            href="https://github.com/Mkid095/fidscript-deploy"
            target="_blank"
            rel="noreferrer"
            className="rounded-md px-3 py-1.5 text-sm text-zinc-600 transition hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
          >
            Source
          </a>
          <Link
            href="/login"
            className="ml-2 rounded-md bg-orange-500 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-orange-600"
          >
            Log in
          </Link>
        </div>
      </nav>
    </header>
  );
}
