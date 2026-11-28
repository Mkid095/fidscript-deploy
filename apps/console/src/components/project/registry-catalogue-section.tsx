'use client';

import { useMemo, useState, useTransition } from 'react';
import { Plus, Search, Trash2 } from 'lucide-react';

import { CopyButton } from '@/components/design/ui';
import type { CataloguePackage } from '@/lib/api/project-registry';

import {
  assignProjectPackageAction,
  unassignProjectPackageAction,
} from '@/app/(project)/projects/[projectId]/packages/actions';

import {
  CARD,
  DIVIDE,
  EMPTY,
  ERROR_BOX,
  INPUT,
  LABEL,
  MONO,
  SELECT,
  SUB,
  TITLE,
  OK_TEXT,
  BTN,
  BTN_GHOST,
} from './email-design';

/**
 * The registry's catalogue, with this project's choices marked.
 *
 * The honest shape of it: the registry records no per-account ownership, so
 * this is what the registry holds — the scoped packages, its own — with
 * each one's status against the project: assigned, its installed version,
 * whether a newer one exists. Choosing a package is a button, not a side
 * effect of connecting an account.
 */
export function RegistryCatalogueSection({
  projectId,
  catalogue,
  registryUrl,
  hasConnection,
}: {
  projectId: string;
  catalogue: CataloguePackage[];
  registryUrl: string;
  /** A non-disconnected connection exists: assignment records it. */
  hasConnection: boolean;
}) {
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const scopes = useMemo(
    () =>
      [...new Set(catalogue.map((entry) => entry.scope))].filter(
        (entry) => entry !== '',
      ),
    [catalogue],
  );

  const rows = useMemo(
    () =>
      catalogue
        .filter((entry) => !scope || entry.scope === scope)
        .filter(
          (entry) =>
            !query || entry.name.toLowerCase().includes(query.toLowerCase()),
        )
        .map((entry) => ({
          ...entry,
          updateAvailable:
            entry.assigned &&
            entry.installedVersion !== null &&
            entry.installedVersion !== entry.latestVersion,
        })),
    [catalogue, query, scope],
  );

  const assign = (name: string) => {
    setError(null);
    setNotice(null);
    startTransition(async () => {
      const response = await assignProjectPackageAction(projectId, name);
      if (response.error) setError(response.error);
      else setNotice(`${name} is now this project's. It joins the next build — nothing was installed in a running app.`);
    });
  };

  const unassign = (name: string) => {
    setError(null);
    setNotice(null);
    startTransition(async () => {
      const response = await unassignProjectPackageAction(projectId, name);
      if (response.error) setError(response.error);
      else setNotice(`${name} is no longer this project's. The registry still holds it; the next build stops merging it in.`);
    });
  };

  return (
    <section className={CARD}>
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-zinc-200 dark:border-zinc-800/80 px-6 py-4">
        <div>
          <h2 className={TITLE}>Packages</h2>
          <p className={`mt-0.5 ${SUB}`}>
            What the registry holds. Assign the ones this project uses —
            nothing about connecting an account assigned anything by itself.
          </p>
        </div>
        <span className="text-xs font-mono tabular-nums text-zinc-500 dark:text-zinc-400">
          {catalogue.length} package{catalogue.length === 1 ? '' : 's'}
        </span>
      </div>

      <div className="grid grid-cols-1 gap-3 border-b border-zinc-200 dark:border-zinc-800/80 p-6 sm:grid-cols-12">
        <div className="sm:col-span-6">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-zinc-400" />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search the catalogue…"
              className={`${INPUT} ${MONO} pl-8`}
            />
          </div>
        </div>
        <div className="sm:col-span-4">
          <label className={LABEL} htmlFor="registry-scope">
            Scope
          </label>
          <select
            id="registry-scope"
            value={scope}
            onChange={(event) => setScope(event.target.value)}
            className={SELECT}
          >
            <option value="">All scopes</option>
            {scopes.map((entry) => (
              <option key={entry} value={entry}>
                {entry}
              </option>
            ))}
          </select>
        </div>
      </div>

      {notice ? (
        <div className="m-6 mt-4 rounded-md border border-emerald-500/30 bg-emerald-500/5 p-3 text-xs">
          <span className={OK_TEXT}>{notice}</span>
        </div>
      ) : null}
      {error ? <div className={`${ERROR_BOX} m-6`}>{error}</div> : null}

      {!hasConnection ? (
        <div className={EMPTY}>
          Assignments are recorded against a connected account. Connect one
          above, then choose what this project uses.
        </div>
      ) : rows.length === 0 ? (
        <div className={EMPTY}>
          {catalogue.length === 0
            ? 'The registry holds no packages yet — or it did not answer, and the catalogue cannot be read right now.'
            : 'Nothing matches the search or the scope.'}
        </div>
      ) : (
        <div className={DIVIDE}>
          {rows.map((entry) => (
            <div
              key={entry.name}
              className="flex flex-wrap items-center justify-between gap-3 px-6 py-3.5"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className={`${MONO} text-xs font-semibold text-zinc-900 dark:text-zinc-100`}>
                    {entry.name}
                  </span>
                  <span className="text-[10px] font-mono text-zinc-400">
                    {entry.latestVersion}
                  </span>
                  {entry.updateAvailable ? (
                    <span className="rounded-full bg-amber-500/10 px-2 py-0.5 text-[10px] font-semibold text-amber-600 dark:text-amber-400">
                      update available
                    </span>
                  ) : null}
                </div>
                {entry.description ? (
                  <div className={`mt-0.5 truncate ${SUB}`}>{entry.description}</div>
                ) : null}
              </div>

              <div className="flex shrink-0 items-center gap-2.5">
                {entry.assigned ? (
                  <>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                        entry.syncState === 'FAILED'
                          ? 'bg-rose-500/10 text-rose-600 dark:text-rose-400'
                          : 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                      }`}
                    >
                      {entry.installedVersion
                        ? `in builds: ${entry.installedVersion}`
                        : 'assigned — joins the next build'}
                    </span>
                    <button
                      type="button"
                      onClick={() => unassign(entry.name)}
                      className="inline-flex items-center gap-1 rounded-md border border-zinc-200 dark:border-zinc-800 px-2.5 py-1 text-[11px] font-medium text-zinc-600 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-800 disabled:opacity-40"
                      disabled={pending}
                    >
                      <Trash2 className="h-3 w-3" />
                      <span>Unassign</span>
                    </button>
                    <CopyButton
                      value={`npm install ${entry.name} --registry ${registryUrl}`}
                      label="Copy install"
                    />
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => assign(entry.name)}
                    className={`${BTN} ${BTN_GHOST} px-3 py-1`}
                    disabled={pending}
                  >
                    <Plus className="h-3.5 w-3.5 text-orange-500" />
                    <span>Assign to this project</span>
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {pending ? (
        <div className="border-t border-zinc-200 dark:border-zinc-800/80 px-6 py-2.5 text-[11px] text-zinc-500 dark:text-zinc-400">
          Saving…
        </div>
      ) : null}
    </section>
  );
}
