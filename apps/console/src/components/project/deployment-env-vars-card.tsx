'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Plus, X, FileUp, Eye, EyeOff } from 'lucide-react';

import {
  saveProjectEnvVarsAction,
  deleteProjectEnvVarAction,
  type ProjectEnvVar,
} from '@/app/(project)/projects/[projectId]/deployments/actions';
import { parseEnvText } from './deployment-configure-step';

/**
 * The project's environment variables — the values a deployment builds with.
 *
 * The values are encrypted on the platform and read back masked, so a value
 * that was already stored shows as dots until it is deliberately re-typed.
 * Only what is new or re-typed is written back; a masked value that is left
 * alone is never sent, so the stored secret is not clobbered by its own
 * mask. Removing a row removes the key; the next build reads the rest.
 */

interface Row {
  id: number;
  key: string;
  value: string;
  /** The value came in masked and was not re-typed: do not write it back. */
  masked: boolean;
  /** Newly added on this screen: always written. */
  isNew: boolean;
  removed: boolean;
}

let nextRowId = 1;
const makeRow = (key = '', value = '', masked = false): Row => ({
  id: nextRowId++,
  key,
  value,
  masked,
  isNew: !masked,
  removed: false,
});

const inputClass =
  'w-full px-3 py-2 text-xs font-mono rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-orange-500/40';

export function DeploymentEnvVarsCard({
  projectId,
  envVars,
}: {
  projectId: string;
  envVars: ProjectEnvVar[];
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  // Load the stored rows. A value that is not a literal string the API could
  // hand back is treated as masked and is never written back as-is.
  const [rows, setRows] = useState<Row[]>(() =>
    envVars.map((entry) => makeRow(entry.key, entry.value, true)),
  );
  const [paste, setPaste] = useState('');
  const [revealed, setRevealed] = useState<Set<number>>(new Set());

  const setRow = (id: number, patch: Partial<Row>) =>
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));

  const addBlank = () => setRows((prev) => [...prev, makeRow()]);

  const addPairs = (pairs: Array<{ key: string; value: string }>) =>
    setRows((prev) => {
      const existing = new Set(
        prev.filter((r) => !r.removed).map((r) => r.key.trim().toUpperCase()),
      );
      const fresh = pairs.filter(
        (p) => p.key && !existing.has(p.key.trim().toUpperCase()),
      );
      if (!fresh.length) return prev;
      return [
        ...prev,
        ...fresh.map((p) => makeRow(p.key.toUpperCase(), p.value)),
      ];
    });

  const remove = (id: number) => setRow(id, { removed: true });

  const toggleReveal = (id: number) =>
    setRevealed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const hasChanges = rows.some(
    (r) => (r.isNew && !r.removed) || r.removed,
  ) ||
    rows.some((r) => !r.isNew && !r.masked && !r.removed);

  const save = () => {
    setError(null);
    setSuccess(null);
    startTransition(async () => {
      // Write the new and re-typed values (never a bare mask), then drop the
      // removed keys.
      const toSave = rows.filter(
        (r) => !r.removed && (r.isNew || !r.masked),
      );
      const removed = rows.filter((r) => r.removed);

      if (toSave.length) {
        const saved = await saveProjectEnvVarsAction(
          projectId,
          toSave.map((r) => ({ key: r.key, value: r.value })),
        );
        if (saved.error) {
          setError(saved.error);
          return;
        }
      }
      for (const row of removed) {
        const deleted = await deleteProjectEnvVarAction(projectId, row.key);
        if (deleted.error) {
          setError(deleted.error);
          return;
        }
      }
      setSuccess('Saved.');
      router.refresh();
    });
  };

  const empty = rows.every((r) => r.removed || !r.key.trim());

  return (
    <section className="rounded-lg border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-zinc-900/40">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            Environment variables
          </h2>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            The values a deployment builds with. Encrypted on the platform;
            re-type a stored value to change it.
          </p>
        </div>
      </div>

      <div className="mt-4 space-y-2">
        {rows.map((row) =>
          row.removed ? null : (
            <div key={row.id} className="flex items-center gap-2">
              <div className="min-w-0 flex-1">
                <input
                  type="text"
                  value={row.key}
                  onChange={(e) =>
                    setRow(row.id, {
                      key: e.target.value.toUpperCase(),
                      isNew: row.isNew || !row.masked,
                      masked: false,
                    })
                  }
                  onPaste={(e) => {
                    const text = e.clipboardData.getData('text');
                    if (text.includes('\n') || text.includes('=')) {
                      const pairs = parseEnvText(text);
                      if (pairs.length) {
                        e.preventDefault();
                        addPairs(pairs);
                      }
                    }
                  }}
                  placeholder="EXAMPLE_NAME"
                  autoComplete="off"
                  aria-label="Variable name"
                  className={`${inputClass}`}
                />
              </div>
              <div className="min-w-0 flex-1">
                <input
                  type={revealed.has(row.id) || !row.masked ? 'text' : 'password'}
                  value={row.value}
                  onChange={(e) =>
                    setRow(row.id, {
                      value: e.target.value,
                      isNew: true,
                      masked: false,
                    })
                  }
                  placeholder={row.masked ? 'stored' : 'value'}
                  autoComplete="off"
                  aria-label="Variable value"
                  className={`${inputClass}`}
                />
              </div>
              {row.masked ? (
                <button
                  type="button"
                  onClick={() => toggleReveal(row.id)}
                  className="p-1.5 text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100"
                  aria-label={revealed.has(row.id) ? 'Hide value' : 'Reveal value'}
                  title="The API keeps the real value server-side; this only toggles the on-screen mask."
                >
                  {revealed.has(row.id) ? (
                    <EyeOff className="h-3.5 w-3.5" />
                  ) : (
                    <Eye className="h-3.5 w-3.5" />
                  )}
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => remove(row.id)}
                className="p-1.5 text-zinc-400 hover:text-rose-600 dark:hover:text-rose-400"
                aria-label={`Remove ${row.key || 'variable'}`}
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ),
        )}

        {empty ? (
          <p className="rounded-md border border-dashed border-zinc-300 px-3 py-3 text-center text-xs text-zinc-500 dark:border-zinc-700 dark:text-zinc-400">
            No variables stored yet.
          </p>
        ) : null}
      </div>

      <div className="mt-3 flex items-center gap-2">
        <input
          type="text"
          value={paste}
          onChange={(e) => setPaste(e.target.value)}
          placeholder="Paste .env lines, one per line (NAME=value)"
          autoComplete="off"
          className={`${inputClass} min-w-0 flex-1`}
        />
        <button
          type="button"
          onClick={() => {
            const pairs = parseEnvText(paste);
            if (pairs.length) {
              addPairs(pairs);
              setPaste('');
            }
          }}
          disabled={!paste.trim()}
          className="inline-flex shrink-0 items-center gap-1 rounded-md border border-zinc-200 px-3 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-40 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-800"
        >
          <FileUp className="h-3.5 w-3.5" aria-hidden />
          Add
        </button>
        <button
          type="button"
          onClick={addBlank}
          className="inline-flex shrink-0 items-center gap-1 rounded-md border border-zinc-200 px-3 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-800"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden />
          Add variable
        </button>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={save}
          disabled={pending || !hasChanges}
          className="rounded-md bg-orange-500 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-orange-600 disabled:opacity-50"
        >
          Save variables
        </button>
        {success ? (
          <span className="text-xs text-emerald-600 dark:text-emerald-400">
            {success}
          </span>
        ) : null}
      </div>

      {error ? (
        <p className="mt-2 text-xs text-rose-600 dark:text-rose-400">{error}</p>
      ) : null}
    </section>
  );
}
