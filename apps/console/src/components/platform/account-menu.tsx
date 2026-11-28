'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  ChevronDown,
  Globe,
  LogOut,
  Settings,
} from 'lucide-react';
import { useState } from 'react';

/**
 * The account menu, in the new design.
 *
 * A bordered button at the bottom of the column — initials, name, and the
 * way out — with the destinations floating above it. The same items the
 * old menu carried: the settings, the applications, the keys, the guide,
 * and the sign-out.
 */
export function AccountMenu({
  name,
  email,
}: {
  name: string | null;
  email: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);

  function close() {
    setOpen(false);
  }

  async function signOut() {
    await fetch('/console/api/v1/auth/logout', { method: 'POST' });
    close();
    router.replace('/login');
    router.refresh();
  }

  const initials = (name ?? email).slice(0, 2).toUpperCase();

  return (
    <div className="relative">
      {/* The menu, above the button. */}
      {open ? (
        <div className="absolute bottom-full right-0 left-3 z-40 mb-2 rounded-lg border border-zinc-200 bg-white py-1.5 text-xs shadow-xl dark:border-zinc-800 dark:bg-zinc-900">
          <div className="border-b border-zinc-200 px-3 py-2 dark:border-zinc-800">
            <p className="truncate font-semibold text-zinc-900 dark:text-zinc-100">
              {name ?? email}
            </p>
            <p className="mt-0.5 truncate text-[11px] text-zinc-500 dark:text-zinc-400">
              {email}
            </p>
          </div>

          <nav className="py-1">
            <MenuLink href="/settings" onNavigate={close} icon={Settings}>
              Account settings
            </MenuLink>
            <MenuLink
              href="/settings/applications"
              onNavigate={close}
              icon={Settings}
            >
              Applications
            </MenuLink>
            <MenuLink
              href="/settings/api-keys"
              onNavigate={close}
              icon={Settings}
            >
              API keys &amp; MCP
            </MenuLink>
            <MenuLink href="/docs" onNavigate={close} icon={Globe}>
              Documentation
            </MenuLink>
          </nav>

          <div className="my-1 border-t border-zinc-200 dark:border-zinc-800" />

          <button
            type="button"
            onClick={signOut}
            className="flex w-full items-center gap-2 px-3 py-2 text-left font-medium text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/30"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span>Log out</span>
          </button>
        </div>
      ) : null}

      {/* The button. */}
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-2.5 rounded-lg border border-zinc-200/80 p-2.5 text-left transition-colors hover:border-zinc-300 dark:border-zinc-800/80 dark:hover:border-zinc-700"
      >
        <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-zinc-900 text-[11px] font-semibold text-white dark:bg-zinc-800">
          {initials}
        </div>
        <div className="min-w-0 flex-1">
          <div className="truncate text-xs font-medium text-zinc-900 dark:text-zinc-100">
            {name ?? email}
          </div>
          <div className="truncate text-[11px] text-zinc-500 dark:text-zinc-400">
            {email}
          </div>
        </div>
        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
      </button>
    </div>
  );
}

function MenuLink({
  href,
  onNavigate,
  icon: Icon,
  children,
}: {
  href: string;
  onNavigate?: () => void;
  icon: React.ComponentType<{ className?: string }>;
  children: React.ReactNode;
}) {
  return (
    <Link
      href={href}
      onClick={onNavigate}
      className="flex w-full items-center gap-2 px-3 py-2 text-left text-zinc-700 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800"
    >
      <Icon className="h-3.5 w-3.5 text-zinc-400" />
      <span>{children}</span>
    </Link>
  );
}
