'use client';

import { useState, useTransition } from 'react';

import { CopyButton } from '@/components/design/ui';
import type { RegistryPackage } from '@/lib/api/packages';

/**
 * One package in the registry.
 *
 * It opens to show what is in it: the versions, the tags, and the README it
 * was published with — all of it read from the registry, not remembered.
 */
export function PackageRow({
  entry,
  detail,
}: {
  entry: RegistryPackage;
  detail: {
    name: string;
    description?: string;
    latest?: string;
    tags: Record<string, string>;
    versions: string[];
    readme?: string;
  } | null;
}) {
  const [open, setOpen] = useState(false);
  const [pending] = useTransition();

  const version = entry.latest ?? entry.versions[0];
  const installCmd = version ? `npm install ${entry.name}@${version}` : null;

  return (
    <div className="px-6 py-3.5 flex items-center justify-between gap-4 text-xs">
      <div className="min-w-0">
        <div className="font-mono font-semibold text-zinc-900 dark:text-zinc-100 truncate">
          {entry.name}
          {version ? `@${version}` : ''}
        </div>
        <div className="mt-0.5 text-zinc-500 dark:text-zinc-400 truncate">
          npm registry
          {entry.versions.length > 0
            ? ` · ${entry.versions.length} version${entry.versions.length === 1 ? '' : 's'}`
            : ''}
          {entry.description ? ` · ${entry.description}` : ''}
        </div>
      </div>

      <div className="flex items-center gap-2 shrink-0">
        {installCmd ? (
          <CopyButton
            value={installCmd}
            label="Copy install"
          />
        ) : null}
        <button
          type="button"
          disabled={pending}
          onClick={() => setOpen(!open)}
          className="px-2.5 py-1 text-xs font-medium rounded-md border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-800 transition-colors whitespace-nowrap"
        >
          {open ? 'Close' : 'Open'}
        </button>
      </div>

      {open ? (
        <div className="w-full mt-3 space-y-3 p-3 rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/60">
          {detail ? (
            <>
              {Object.keys(detail.tags).length > 0 ? (
                <div>
                  <p className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    Tags
                  </p>
                  <div className="mt-1.5 flex flex-wrap gap-2">
                    {Object.entries(detail.tags).map(([tag, v]) => (
                      <span key={tag} className="text-xs text-zinc-500 dark:text-zinc-400">
                        <span className="font-mono text-zinc-900 dark:text-zinc-100">
                          {tag}
                        </span>{' '}
                        → {v}
                      </span>
                    ))}
                  </div>
                </div>
              ) : null}

              <div>
                <p className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                  Versions
                </p>
                <div className="mt-1.5 flex flex-wrap gap-2">
                  {detail.versions.map((v) => (
                    <span key={v} className="font-mono text-xs text-zinc-900 dark:text-zinc-100">
                      {v}
                    </span>
                  ))}
                </div>
              </div>

              {detail.readme ? (
                <div>
                  <p className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                    The README
                  </p>
                  <pre className="mt-1.5 max-h-64 overflow-auto whitespace-pre-wrap text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
                    {detail.readme.slice(0, 2000)}
                  </pre>
                </div>
              ) : null}
            </>
          ) : (
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              The registry did not answer with the details of this package.
            </p>
          )}
        </div>
      ) : null}
    </div>
  );
}
