'use client';

import { useState, useTransition } from 'react';
import { KeyRound, Plus, Trash2 } from 'lucide-react';

import { CopyButton } from '@/components/design/ui';

import {
  createEmailKeyAction,
  deleteEmailKeyAction,
} from '@/app/(project)/projects/[projectId]/email/actions';

import {
  CARD,
  DIVIDE,
  EMPTY,
  ERROR_BOX,
  INPUT,
  LABEL,
  MONO,
  OK_BOX,
  OK_TEXT,
  SUB,
  TITLE,
  BTN,
  BTN_GHOST,
  BTN_ICON,
  BTN_PRIMARY,
} from './email-design';

/**
 * The keys that send mail.
 *
 * A key is shown once, when it is made — the platform keeps only its hash,
 * so it cannot be shown again. The show-once panel stands under the form,
 * and the key is copied from there.
 */
export function EmailKeysSection({
  projectId,
  keys,
}: {
  projectId: string;
  keys: Array<{ id: string; name: string; createdAt: string }>;
}) {
  const [name, setName] = useState('');
  const [made, setMade] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const create = () => {
    setError(null);
    setMade(null);
    startTransition(async () => {
      const result = await createEmailKeyAction(projectId, name.trim());
      if (result.error) setError(result.error);
      else {
        setMade(result.key ?? null);
        setName('');
      }
    });
  };

  const remove = (keyId: string) => {
    setError(null);
    startTransition(async () => {
      const result = await deleteEmailKeyAction(projectId, keyId);
      if (result.error) setError(result.error);
    });
  };

  return (
    <section className={CARD}>
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-zinc-200 dark:border-zinc-800/80 px-6 py-4">
        <div>
          <h2 className={TITLE}>Sending keys</h2>
          <p className={`mt-0.5 ${SUB}`}>
            A key sends mail on this project&apos;s behalf, from a script or an application.
          </p>
        </div>
        <span className="text-xs font-mono tabular-nums text-zinc-500 dark:text-zinc-400">
          {keys.length} key{keys.length === 1 ? '' : 's'}
        </span>
      </div>

      {keys.length === 0 ? (
        <div className={EMPTY}>
          No key yet. A key sends mail on this project&apos;s behalf.
        </div>
      ) : (
        <div className={DIVIDE}>
          {keys.map((key) => (
            <div
              key={key.id}
              className="flex items-center justify-between gap-3 px-6 py-3 text-xs"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <KeyRound className="h-3.5 w-3.5 shrink-0 text-orange-500" />
                  <span className="truncate font-semibold text-zinc-900 dark:text-zinc-100">
                    {key.name}
                  </span>
                </div>
                <div className={`mt-0.5 ${SUB}`}>
                  made {new Date(key.createdAt).toLocaleDateString()}
                </div>
              </div>
              <button
                type="button"
                onClick={() => remove(key.id)}
                className={BTN_ICON}
                aria-label={`Remove key ${key.name}`}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="border-t border-zinc-200 dark:border-zinc-800/80 p-6">
        <div className="max-w-xl space-y-4">
          <div>
            <label className={LABEL} htmlFor="key-name">
              Name
            </label>
            <input
              id="key-name"
              type="text"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="What the key is for — 'the website', 'the nightly report'"
              className={INPUT}
            />
          </div>

          {error ? <div className={ERROR_BOX}>{error}</div> : null}

          <button
            type="button"
            onClick={create}
            disabled={!name.trim() || pending}
            className={`${BTN} ${BTN_PRIMARY} px-3 py-1.5`}
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{pending ? 'Making…' : 'Make a key'}</span>
          </button>
        </div>
      </div>

      {made !== null ? (
        <div className={`${OK_BOX} mx-6 mb-6`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className={`${OK_TEXT} text-xs`}>
              The key is shown once and cannot be recovered. Copy it now.
            </p>
            <div className="flex items-center gap-2">
              <CopyButton value={made} label="Copy key" />
              <button
                type="button"
                onClick={() => setMade(null)}
                className={`${BTN} ${BTN_GHOST} px-3 py-1`}
              >
                I have saved it
              </button>
            </div>
          </div>
          <p className={`mt-2 break-all ${MONO} text-xs text-zinc-900 dark:text-zinc-100`}>
            {made}
          </p>
        </div>
      ) : null}
    </section>
  );
}
