'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { Lock, Search } from 'lucide-react';

import type { GithubRepo } from '@/lib/api/integrations';

/**
 * Where the code comes from.
 *
 * The repositories the connected GitHub account can reach — with a search,
 * because an account with a hundred repositories is not a list anybody can
 * use. When no account is connected, the address is still there: a public
 * repository needs no connection at all.
 */
export function DeploymentSourceStep({
  gitUrl,
  branch,
  repos,
  githubAccount,
  onChange,
  onPick,
  onImport,
}: {
  gitUrl: string;
  branch: string;
  /** The repositories the connected account can reach. */
  repos: GithubRepo[];
  /** The connected GitHub account, when there is one. */
  githubAccount?: { connected: boolean; username: string | null };
  onChange: (next: { gitUrl: string; branch: string }) => void;
  /**
   * Pressing a repository — it goes straight to the reading of it. A
   * repository chosen from the list should not also have to find the next
   * button; the click is the choice.
   */
  onPick?: (pick: { gitUrl: string; branch: string }) => void;
  /** The typed address is imported. */
  onImport?: (gitUrl: string, branch: string) => void;
}) {
  const [search, setSearch] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);

  // The search box is the place to look — and "/" is the way to it.
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      const tag = (document.activeElement as HTMLElement | null)?.tagName;
      if (event.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(tag ?? '')) {
        event.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  const shown = useMemo(() => {
    const needle = search.trim().toLowerCase();
    if (!needle) return repos.slice(0, 50);
    return repos
      .filter(
        (repo) =>
          repo.full_name.toLowerCase().includes(needle) ||
          (repo.description ?? '').toLowerCase().includes(needle),
      )
      .slice(0, 50);
  }, [repos, search]);

  const account =
    githubAccount?.connected && githubAccount.username
      ? githubAccount.username
      : null;

  const inputClass =
    'px-3 py-2 text-xs font-mono rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-orange-500/40';

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          Import a Git repository
        </h2>
        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          Choose a repository from GitHub, or paste any repository address.
        </p>
      </div>

      {/* The address, for anybody — a public repository needs no connection. */}
      <div className="flex flex-wrap items-center gap-3">
        <input
          type="text"
          value={gitUrl}
          onChange={(event) =>
            onChange({ gitUrl: event.target.value, branch })
          }
          placeholder="owner/repository, or the https address"
          autoComplete="off"
          className={`${inputClass} min-w-[240px] flex-1`}
        />
        <input
          type="text"
          value={branch}
          onChange={(event) =>
            onChange({ gitUrl, branch: event.target.value })
          }
          placeholder="main"
          aria-label="Branch"
          autoComplete="off"
          className={`${inputClass} w-28`}
        />
        <button
          type="button"
          disabled={!gitUrl.trim()}
          onClick={() => onImport?.(gitUrl, branch)}
          className="rounded-md bg-orange-500 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-orange-600 disabled:opacity-40"
        >
          Import
        </button>
      </div>

      {repos.length > 0 ? (
        <div className="space-y-3">
          <div className="flex items-center justify-between text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
            <span>{`Or choose from ${account ?? 'your GitHub account'}`}</span>
          </div>

          <div className="relative">
            <Search
              className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400"
            />
            <input
              ref={searchRef}
              type="text"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search repositories…"
              aria-label="Search repositories"
              className="w-full pl-8 pr-3 py-2 text-xs rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-orange-500/40"
            />
          </div>

          {shown.length === 0 ? (
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              Nothing matches that.
            </p>
          ) : (
            <ul className="max-h-64 divide-y divide-zinc-200 overflow-y-auto rounded-md border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
              {shown.map((repo) => (
                <li key={repo.full_name}>
                  <button
                    type="button"
                    onClick={() => {
                      const pick = {
                        gitUrl: `https://github.com/${repo.full_name}`,
                        branch: repo.default_branch || 'main',
                      };
                      onChange(pick);
                      onPick?.(pick);
                    }}
                    className="flex w-full items-center justify-between gap-4 px-4 py-3 text-left transition-colors hover:bg-zinc-50 dark:hover:bg-zinc-900/60"
                  >
                    <span className="min-w-0">
                      <span className="block truncate font-mono text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                        {repo.full_name}
                      </span>
                      {repo.description ? (
                        <span className="block truncate text-[11px] text-zinc-500 dark:text-zinc-400">
                          {repo.description}
                        </span>
                      ) : null}
                    </span>
                    <span className="flex shrink-0 items-center gap-3">
                      {repo.private ? (
                        <Lock className="h-3.5 w-3.5 text-zinc-400" aria-hidden />
                      ) : null}
                      <span className="rounded-md border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-900 hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:bg-zinc-800">
                        Import
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          No repositories are listed.{' '}
          <Link
            href="/settings/integrations"
            className="text-orange-600 hover:underline dark:text-orange-400"
          >
            Connect GitHub
          </Link>{' '}
          to pick from your account, or use the address above for a public
          repository.
        </p>
      )}
    </div>
  );
}
