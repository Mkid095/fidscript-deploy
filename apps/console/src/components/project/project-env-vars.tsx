'use client';

import { useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';

import { CopyButton, ScrollArea } from '@/components/design/ui';

/**
 * The project's environment, as a vault.
 *
 * The values come from the API, which decides who may see them: the owner
 * and the admins see the value, everybody else sees `[masked]`.
 *
 * The console **masks them anyway** — a secret is not something to leave
 * sitting on a screen, and it is not something a screenshot should carry.
 * They are revealed one at a time, and only on purpose.
 *
 * There is no adding or deleting here: the platform has no endpoint for
 * it, and the vault does not pretend to one.
 */
export function ProjectEnvVars({
  variables,
}: {
  variables: Array<{ key: string; value: string; encrypted: boolean }>;
}) {
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});

  return (
    <section className="rounded-lg border border-zinc-200 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/40 overflow-hidden">
      <div className="px-6 py-4 border-b border-zinc-200 dark:border-zinc-800/80 flex items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            Environment
          </h2>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            The variables this project ships with. Masked on screen,
            revealed one at a time.
          </p>
        </div>
        <span className="text-xs font-mono tabular-nums text-zinc-500">
          {variables.length} key{variables.length === 1 ? '' : 's'}
        </span>
      </div>

      {variables.length === 0 ? (
        <div className="p-4 px-6 py-6 rounded-md border border-dashed border-zinc-200 dark:border-zinc-800 text-xs text-zinc-500 dark:text-zinc-400">
          No variables yet. The variables a deployment ships with are set
          here.
        </div>
      ) : (
        <ScrollArea
          orientation="vertical"
          className="max-h-72 divide-y divide-zinc-200 dark:divide-zinc-800/80"
        >
          {variables.map((variable) => {
            const shown = revealed[variable.key];
            const masked = variable.value === '[masked]';
            return (
              <div
                key={variable.key}
                className="px-6 py-3 flex items-center justify-between gap-3 text-xs"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="font-mono font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                      {variable.key}
                    </span>
                    {variable.encrypted ? (
                      <span className="text-[11px] text-emerald-600 dark:text-emerald-400">
                        Encrypted
                      </span>
                    ) : null}
                  </div>
                  <div className="mt-0.5 font-mono text-zinc-500 dark:text-zinc-400 truncate">
                    {masked
                      ? 'hidden — you may not see this value'
                      : shown
                        ? variable.value
                        : '••••••••••••••••••••••••'}
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {!masked ? (
                    <button
                      type="button"
                      onClick={() =>
                        setRevealed({ ...revealed, [variable.key]: !shown })
                      }
                      className="p-1.5 rounded border border-zinc-200 dark:border-zinc-800 text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100"
                      aria-label={
                        shown
                          ? `Hide ${variable.key}`
                          : `Show ${variable.key}`
                      }
                    >
                      {shown ? (
                        <EyeOff className="h-3.5 w-3.5" />
                      ) : (
                        <Eye className="h-3.5 w-3.5" />
                      )}
                    </button>
                  ) : null}
                  {!masked ? (
                    <CopyButton value={variable.value} label="Copy" />
                  ) : null}
                </div>
              </div>
            );
          })}
        </ScrollArea>
      )}
    </section>
  );
}
