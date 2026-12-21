'use client';

import * as React from 'react';

import { useRouter } from 'next/navigation';
import type { RegistryPackage } from '@/lib/api/packages';

/**
 * The registry's own packages, browsed in the console: a filter over the
 * catalogue the server read, and a deep link to one package's details.
 * The details render on the page itself (server-read), so this only moves
 * the address.
 */
export function RegistryPackagesBrowser({
  packages,
}: {
  packages: RegistryPackage[];
}) {
  const [filter, setFilter] = React.useState('');
  const router = useRouter();

  const needle = filter.trim().toLowerCase();
  const visible = packages.filter(
    (p) =>
      !needle ||
      p.name.toLowerCase().includes(needle) ||
      (p.description ?? '').toLowerCase().includes(needle),
  );

  const open = (name: string) => {
    router.replace(`/settings/registry?pkg=${encodeURIComponent(name)}`, {
      scroll: false,
    });
  };

  return (
    <section className="rounded-lg border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-zinc-900/40">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            The registry&rsquo;s packages
          </h2>
          <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
            Read from the registry&rsquo;s own store — what is really
            published, not what the platform remembers.
          </p>
        </div>
        <input
          type="text"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Filter the packages…"
          className="w-56 rounded-md border border-zinc-200 bg-zinc-50 px-3 py-1.5 text-xs text-zinc-900 placeholder:text-zinc-400 focus:outline-none focus:ring-2 focus:ring-orange-500/40 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
        />
      </div>

      {visible.length === 0 ? (
        <p className="mt-4 text-xs text-zinc-500 dark:text-zinc-400">
          {packages.length === 0
            ? 'The registry holds no packages yet.'
            : 'No package matches the filter.'}
        </p>
      ) : (
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
          {visible.map((p) => (
            <button
              key={p.name}
              type="button"
              onClick={() => open(p.name)}
              className="rounded-md border border-zinc-200 p-4 text-left transition-colors hover:border-zinc-300 hover:bg-zinc-50 dark:border-zinc-800 dark:hover:border-zinc-700 dark:hover:bg-zinc-800/60"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="truncate font-mono text-xs font-medium text-zinc-900 dark:text-zinc-100">
                  {p.name}
                </span>
                {p.latest ? (
                  <span className="shrink-0 rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[10px] text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                    v{p.latest}
                  </span>
                ) : null}
              </div>
              {p.description ? (
                <p className="mt-1.5 line-clamp-2 text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                  {p.description}
                </p>
              ) : null}
              <p className="mt-2 font-mono text-[10px] text-zinc-400 dark:text-zinc-500">
                {p.versions.length} version{p.versions.length === 1 ? '' : 's'}
              </p>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
