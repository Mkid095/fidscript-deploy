'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  ChevronDown,
  LayoutDashboard,
  LogOut,
  Menu,
  Moon,
  RotateCw,
  Search,
  Settings,
  SlidersHorizontal,
  Sun,
  X,
} from 'lucide-react';

import { Button } from '@/components/mail/button';
import { cn } from '@/components/mail/cn';
import { getInitials, formatEmailTimestamp } from '@/lib/mailbox/format';
import {
  EMPTY_ADVANCED_FILTER,
  type AdvancedFilter,
  type LiveState,
  type MailContact,
  type MessageSummary,
} from '@/lib/mailbox/types';

interface TopBarProps {
  email: string;
  /** The loaded window the suggestions search, and its rows. */
  rows: MessageSummary[];
  /** The address book, for the people suggestions. */
  contacts: MailContact[];
  searchQuery: string;
  onSearchChange: (value: string) => void;
  advanced: AdvancedFilter;
  onAdvancedChange: (next: AdvancedFilter) => void;
  onOpenMessage: (row: MessageSummary) => void;
  onRefresh: () => void;
  refreshing: boolean;
  /** The live room's state, the top bar's quiet indicator of it. */
  liveState: LiveState;
  onOpenMobileSidebar: () => void;
}

/**
 * The bar over the panes: first-class search — the app's own suggestion
 * list and the advanced narrowing the server does not answer — the live
 * indicator, the theme switch, and the account menu.
 *
 * New mail arrives on a background poll, so the app reports that with a
 * quiet live indicator rather than a bell the user has to chase: the dot
 * is green while the poll is running, amber while the tab is backgrounded,
 * and red while the server is unreachable. It tells the state; it does
 * not change it.
 * The theme toggle writes the platform's own `fidscript_theme` cookie,
 * the way the console's does, so the choice carries across both apps.
 */
export function TopBar({
  email,
  rows,
  contacts,
  searchQuery,
  onSearchChange,
  advanced,
  onAdvancedChange,
  onOpenMessage,
  onRefresh,
  refreshing,
  liveState,
  onOpenMobileSidebar,
}: TopBarProps) {
  const router = useRouter();
  const [profileOpen, setProfileOpen] = useState(false);
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [suggestionsOpen, setSuggestionsOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const searchRef = useRef<HTMLDivElement>(null);
  const profileRef = useRef<HTMLDivElement>(null);
  const filtersRef = useRef<HTMLDivElement>(null);

  const advancedActive =
    advanced.from.trim() !== '' ||
    advanced.subject.trim() !== '' ||
    advanced.hasAttachment ||
    advanced.scope !== 'folder';

  useEffect(() => {
    setTheme(
      document.documentElement.classList.contains('light') ? 'light' : 'dark',
    );
    // The profile picture, if this mailbox has chosen one. The route
    // answers with the image bytes themselves — so a HEAD says yes or
    // no, and the very same URL is the picture's source.
    const url = `/api/avatar?email=${encodeURIComponent(email)}`;
    fetch(url, { method: 'HEAD' })
      .then((res) => {
        if (res.ok) setAvatarUrl(url);
      })
      .catch(() => {
        /* no picture — the monogram stands in */
      });
  }, [email]);

  // Close the popovers when the pointer leaves them for good.
  useEffect(() => {
    function handleOutsideClick(e: MouseEvent) {
      const target = e.target as Node;
      if (searchRef.current && !searchRef.current.contains(target)) {
        setSuggestionsOpen(false);
      }
      if (filtersRef.current && !filtersRef.current.contains(target)) {
        setFiltersOpen(false);
      }
      if (profileRef.current && !profileRef.current.contains(target)) {
        setProfileOpen(false);
      }
    }
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, []);

  function toggleTheme() {
    const next = theme === 'dark' ? 'light' : 'dark';
    document.documentElement.classList.toggle('dark', next === 'dark');
    document.documentElement.classList.toggle('light', next === 'light');
    setTheme(next);

    const base = `fidscript_theme=${next}; path=/; max-age=31536000; samesite=lax`;
    // On the platform's own domain the cookie is written for the whole
    // domain, so the console and the webmail share one preference;
    // elsewhere (a standalone install) it stays on the host itself.
    document.cookie =
      window.location.hostname.endsWith('fidscript.com')
        ? `${base}; domain=.fidscript.com`
        : base;
  }

  async function signOut() {
    setProfileOpen(false);
    await fetch('/api/auth/logout', { method: 'POST' });
    router.push('/login');
    router.refresh();
  }

  // The suggestion list: people the book knows, then the rows the
  // window already carries. Real data only — nothing invented.
  const query = searchQuery.trim().toLowerCase();
  const people = query
    ? contacts
        .filter(
          (contact) =>
            contact.displayName.toLowerCase().includes(query) ||
            contact.email.toLowerCase().includes(query),
        )
        .slice(0, 3)
    : [];
  const messages = query
    ? rows
        .filter((row) => {
          const haystack = [
            row.from?.name,
            row.from?.email,
            row.subject,
            row.preview,
          ]
            .filter(Boolean)
            .join(' ')
            .toLowerCase();
          return haystack.includes(query);
        })
        .slice(0, 4)
    : [];

  return (
    <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-hairline bg-surface-primary px-3 dark:border-hairline sm:px-5 sm:gap-6">
      {/* Left: the phone's drawer trigger, then the search — first class. */}
      <div className="flex min-w-0 max-w-2xl flex-1 items-center gap-2.5">
        <button
          type="button"
          onClick={onOpenMobileSidebar}
          className="icon-btn lg:hidden"
          aria-label="Open navigation drawer"
        >
          <Menu className="h-4 w-4" />
        </button>

        <div ref={searchRef} className="relative min-w-0 flex-1">
          <div className="flex min-h-[38px] items-center gap-2 rounded-lg border border-hairline bg-surface-app px-3 transition-colors focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/20 dark:bg-surface-inset">
            <Search className="h-4 w-4 shrink-0 text-ink-faint" aria-hidden />
            <input
              id="mail-search-input"
              type="search"
              value={searchQuery}
              onChange={(e) => {
                onSearchChange(e.target.value);
                setSuggestionsOpen(true);
              }}
              onFocus={() => setSuggestionsOpen(true)}
              placeholder="Search mail (press /)"
              aria-label="Search emails by sender, subject, or keyword"
              className="min-h-[38px] w-full bg-transparent py-2 text-[13px] text-ink-strong outline-none placeholder:text-ink-faint"
            />
            {(searchQuery || advancedActive) && (
              <button
                type="button"
                onClick={() => {
                  onSearchChange('');
                  onAdvancedChange(EMPTY_ADVANCED_FILTER);
                }}
                className="icon-btn h-6 w-6 shrink-0"
                aria-label="Clear search and filters"
                data-tip="Clear"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
            <button
              type="button"
              onClick={() => setFiltersOpen((open) => !open)}
              className={cn(
                'icon-btn h-6 w-6 shrink-0',
                advancedActive && 'bg-accent-subtle text-accent!',
              )}
              aria-label="Advanced filters"
              data-tip="Filters"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={onRefresh}
              disabled={refreshing}
              className={cn(
                'icon-btn h-6 w-6 shrink-0',
                refreshing && 'animate-spin',
              )}
              aria-label="Refresh the list"
              data-tip="Refresh"
            >
              <RotateCw className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* The suggestion list: the people first, then what the window
              already carries. */}
          {suggestionsOpen && (people.length > 0 || messages.length > 0) && (
            <div className="absolute left-0 right-0 top-full z-30 mt-1.5 overflow-hidden rounded-lg border border-hairline bg-surface-primary shadow-lg dark:border-hairline">
              {people.length > 0 && (
                <div>
                  <div className="px-3 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wider text-ink-faint">
                    People
                  </div>
                  {people.map((contact) => (
                    <button
                      key={contact.id}
                      type="button"
                      onClick={() => {
                        onSearchChange('');
                        onAdvancedChange({
                          ...advanced,
                          from: contact.email,
                        });
                        setSuggestionsOpen(false);
                      }}
                      className="flex w-full items-center gap-2.5 px-3 py-2 text-left transition-colors hover:bg-surface-hover"
                    >
                      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-accent-subtle font-mono text-[10px] font-semibold text-accent">
                        {getInitials(contact.displayName || contact.email)}
                      </span>
                      <span className="min-w-0">
                        <span className="block truncate text-xs font-medium text-ink-strong">
                          {contact.displayName || contact.email}
                        </span>
                        <span className="block truncate font-mono text-[11px] text-ink-faint">
                          {contact.email}
                        </span>
                      </span>
                    </button>
                  ))}
                </div>
              )}
              {messages.length > 0 && (
                <div className={people.length > 0 ? 'border-t border-subtle-line' : ''}>
                  <div className="px-3 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wider text-ink-faint">
                    Messages
                  </div>
                  {messages.map((row) => (
                    <button
                      key={row.id}
                      type="button"
                      onClick={() => {
                        setSuggestionsOpen(false);
                        onOpenMessage(row);
                      }}
                      className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition-colors hover:bg-surface-hover"
                    >
                      <span className="min-w-0">
                        <span
                          className={cn(
                            'block truncate text-xs',
                            row.seen ? 'font-medium text-ink' : 'font-bold text-ink-strong',
                          )}
                        >
                          {row.from?.name || row.from?.email || '(undisclosed)'}
                        </span>
                        <span className="block truncate text-[11px] text-ink-muted">
                          {row.subject || '(No subject)'}
                        </span>
                      </span>
                      <span className="shrink-0 font-mono text-[11px] tabular-nums text-ink-faint">
                        {formatEmailTimestamp(row.receivedAt)}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* The advanced narrowing: the fields the server does not
              answer, applied to what is already loaded. */}
          {filtersOpen && (
            <div
              ref={filtersRef}
              className="absolute left-0 top-full z-30 mt-1.5 w-80 rounded-lg border border-hairline bg-surface-primary p-4 shadow-lg dark:border-hairline"
            >
              <div className="mb-3 text-xs font-semibold text-ink">Filters</div>
              <div className="space-y-3">
                <div>
                  <label htmlFor="filter-from" className="field-label">
                    From
                  </label>
                  <input
                    id="filter-from"
                    type="email"
                    value={advanced.from}
                    onChange={(e) =>
                      onAdvancedChange({ ...advanced, from: e.target.value })
                    }
                    placeholder="sender@domain"
                    className="field-input"
                  />
                </div>
                <div>
                  <label htmlFor="filter-subject" className="field-label">
                    Subject
                  </label>
                  <input
                    id="filter-subject"
                    type="text"
                    value={advanced.subject}
                    onChange={(e) =>
                      onAdvancedChange({ ...advanced, subject: e.target.value })
                    }
                    placeholder="words in the subject"
                    className="field-input"
                  />
                </div>
                <label className="flex cursor-pointer items-center gap-2 text-xs text-ink">
                  <input
                    type="checkbox"
                    checked={advanced.hasAttachment}
                    onChange={(e) =>
                      onAdvancedChange({ ...advanced, hasAttachment: e.target.checked })
                    }
                    className="h-3.5 w-3.5 accent-accent"
                  />
                  <span>Has attachment</span>
                </label>
                <div>
                  <span className="field-label">Scope</span>
                  <div className="flex items-center gap-2">
                    {(['folder', 'all'] as const).map((scope) => (
                      <button
                        key={scope}
                        type="button"
                        onClick={() => onAdvancedChange({ ...advanced, scope })}
                        className={cn(
                          'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                          advanced.scope === scope
                            ? 'bg-accent-subtle text-accent'
                            : 'text-ink-muted hover:bg-surface-hover',
                        )}
                      >
                        {scope === 'folder' ? 'This folder' : 'All mail'}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
              <div className="mt-4 flex items-center justify-between border-t border-subtle-line pt-3">
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => onAdvancedChange({ ...EMPTY_ADVANCED_FILTER, scope: advanced.scope })}
                >
                  Reset
                </Button>
                <Button variant="primary" size="xs" onClick={() => setFiltersOpen(false)}>
                  Done
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Right: live room + theme + account. */}
      <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
        {/* The live room's state: new mail arrives on a background poll,
            and this is how the app says so. Green while it runs, amber
            while the tab is backgrounded, red while the server is out of
            reach. It reports the state; it does not change it. */}
        <span
          className="flex shrink-0 items-center gap-1.5 rounded-full border border-hairline bg-surface-inset px-2 py-1 text-[11px] font-medium text-ink-muted"
          title={
            liveState === 'live'
              ? 'Live — new mail arrives automatically'
              : liveState === 'paused'
                ? 'Paused — this tab is in the background'
                : 'Reconnecting — the mail server is out of reach'
          }
          aria-label={
            liveState === 'live'
              ? 'Live: new mail arrives automatically'
              : liveState === 'paused'
                ? 'Live updates paused: this tab is in the background'
                : 'Live updates reconnecting'
          }
        >
          <span className="relative flex h-2 w-2">
            {liveState === 'live' && (
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-ok opacity-60" />
            )}
            <span
              className={cn(
                'relative inline-flex h-2 w-2 rounded-full',
                liveState === 'live'
                  ? 'bg-ok'
                  : liveState === 'paused'
                    ? 'bg-warn'
                    : 'bg-bad',
              )}
            />
          </span>
          <span className="hidden sm:inline">
            {liveState === 'live'
              ? 'Live'
              : liveState === 'paused'
                ? 'Paused'
                : 'Reconnecting'}
          </span>
        </span>
        <button
          type="button"
          onClick={toggleTheme}
          className="icon-btn"
          aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
          data-tip={theme === 'dark' ? 'Light mode' : 'Dark mode'}
        >
          {theme === 'dark' ? (
            <Sun className="h-4 w-4 text-accent" />
          ) : (
            <Moon className="h-4 w-4" />
          )}
        </button>

        <div ref={profileRef} className="relative">
          <button
            type="button"
            onClick={() => setProfileOpen((prev) => !prev)}
            className="flex min-h-[38px] items-center gap-2 rounded-lg py-1 pl-1.5 pr-2 transition-colors hover:bg-surface-hover"
            aria-label="Account menu"
            aria-expanded={profileOpen}
          >
            {avatarUrl ? (
              <img
                src={avatarUrl}
                alt=""
                className="h-7 w-7 rounded-full border border-hairline object-cover"
              />
            ) : (
              <span className="flex h-7 w-7 items-center justify-center rounded-full bg-accent-subtle font-display text-[11px] font-bold text-accent">
                {getInitials(email.split('@')[0])}
              </span>
            )}
            <span className="hidden max-w-[140px] text-left md:block">
              <span className="block truncate text-xs font-semibold leading-tight text-ink-strong">
                {email.split('@')[0]}
              </span>
              <span className="block truncate text-[11px] leading-tight text-ink-muted">
                {email}
              </span>
            </span>
            <ChevronDown className="hidden h-3.5 w-3.5 shrink-0 text-ink-faint sm:block" />
          </button>

          {profileOpen && (
            <div className="absolute right-0 z-40 mt-2 w-64 overflow-hidden rounded-lg border border-hairline bg-surface-primary shadow-lg dark:border-hairline sm:w-72">
              <div className="flex items-center gap-3 border-b border-subtle-line p-4">
                {avatarUrl ? (
                  <img
                    src={avatarUrl}
                    alt=""
                    className="h-11 w-11 shrink-0 rounded-full border border-hairline object-cover"
                  />
                ) : (
                  <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-accent-subtle font-display text-sm font-bold text-accent">
                    {getInitials(email.split('@')[0])}
                  </span>
                )}
                <div className="min-w-0">
                  <div className="truncate text-xs text-ink-muted">{email}</div>
                </div>
              </div>

              <div className="space-y-0.5 p-1.5">
                <Link
                  href="/"
                  onClick={() => setProfileOpen(false)}
                  className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm text-ink transition-colors hover:bg-surface-hover"
                >
                  <LayoutDashboard className="h-4 w-4 text-ink-muted" />
                  <span>Dashboard</span>
                </Link>
                <Link
                  href="/settings"
                  onClick={() => setProfileOpen(false)}
                  className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm text-ink transition-colors hover:bg-surface-hover"
                >
                  <Settings className="h-4 w-4 text-ink-muted" />
                  <span>Settings</span>
                </Link>
              </div>

              <div className="border-t border-subtle-line p-1.5">
                <button
                  type="button"
                  onClick={() => void signOut()}
                  className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm text-bad transition-colors hover:bg-bad-subtle"
                >
                  <LogOut className="h-4 w-4" />
                  <span>Sign Out</span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
