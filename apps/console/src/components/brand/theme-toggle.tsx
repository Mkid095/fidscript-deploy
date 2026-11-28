'use client';

import { Moon, Sun } from 'lucide-react';

/**
 * The theme toggle.
 *
 * The theme is a cookie the root layout reads, so flipping the <html> class
 * and writing the cookie keeps every later server render on the chosen side.
 * The icon and label follow the real <html> class, so there is no state to
 * fall out of step with.
 */
export function ThemeToggle() {
  const toggle = () => {
    const next = !document.documentElement.classList.contains('dark');
    document.documentElement.classList.toggle('dark', next);
    document.cookie = `fidscript_theme=${next ? 'dark' : 'light'}; path=/; max-age=31536000; samesite=lax`;
  };

  return (
    <button
      type="button"
      onClick={toggle}
      aria-label="Toggle theme"
      className="rounded-md border border-zinc-200 p-1.5 text-zinc-500 hover:text-zinc-900 dark:border-zinc-800 dark:hover:text-zinc-100"
    >
      <Sun className="h-3.5 w-3.5 hidden dark:block" />
      <Moon className="h-3.5 w-3.5 dark:hidden" />
    </button>
  );
}
