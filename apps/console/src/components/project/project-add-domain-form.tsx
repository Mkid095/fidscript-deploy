'use client';

import { useState, useTransition } from 'react';
import { Plus } from 'lucide-react';

import { addDomainAction } from '@/app/(project)/projects/[projectId]/domains/actions';

/**
 * Adding a domain — the quick add in the page's header.
 *
 * The question is not "what is the domain" — it is **who points it at the
 * platform**. When the account is connected, the platform writes the
 * records; otherwise the person sets them by hand from the records the
 * platform shows.
 */
export function ProjectAddDomainForm({
  projectId,
  canWrite,
}: {
  projectId: string;
  canWrite: boolean;
}) {
  const [domain, setDomain] = useState('');
  const [type, setType] = useState('DEPLOYMENT');
  const [mode, setMode] = useState<'auto' | 'manual'>(
    canWrite ? 'auto' : 'manual',
  );
  const [error, setError] = useState<string | null>(null);
  const [added, setAdded] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const add = (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    setAdded(null);
    startTransition(async () => {
      const result = await addDomainAction(projectId, {
        domain,
        type: [type],
        mode,
      });
      if (result.conflict) {
        setError(
          result.error ??
            'That name is assigned to another project. Free it there first, or connect the account that holds it.',
        );
        return;
      }
      if (result.error) {
        setError(result.error);
        return;
      }
      setAdded(domain.trim().toLowerCase());
      setDomain('');
    });
  };

  return (
    <form
      onSubmit={add}
      className="flex flex-col items-end gap-1.5 text-left"
    >
      <div className="flex flex-wrap items-center gap-2">
        <input
          type="text"
          value={domain}
          onChange={(event) => setDomain(event.target.value)}
          placeholder="api.yourdomain.com"
          disabled={pending}
          className="px-3 py-1.5 text-xs font-mono rounded-md border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 focus:outline-none focus:ring-2 focus:ring-orange-500/40 w-52 disabled:opacity-40"
        />
        <select
          value={type}
          onChange={(event) => setType(event.target.value)}
          disabled={pending}
          className="px-2.5 py-1.5 text-xs rounded-md border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 disabled:opacity-40"
          aria-label="What the domain is for"
        >
          <option value="DEPLOYMENT">Deployments</option>
          <option value="EMAIL">Email</option>
          <option value="INBOUND_EMAIL">Inbound email</option>
          <option value="API">API</option>
          <option value="REDIRECT">Redirect</option>
        </select>
        {canWrite ? (
          <select
            value={mode}
            onChange={(event) =>
              setMode(event.target.value as 'auto' | 'manual')
            }
            disabled={pending}
            className="px-2.5 py-1.5 text-xs rounded-md border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 disabled:opacity-40"
            aria-label="Who points it at the platform"
          >
            <option value="auto">The platform writes it</option>
            <option value="manual">I set the records</option>
          </select>
        ) : null}
        <button
          type="submit"
          disabled={!domain.trim() || pending}
          className="px-3.5 py-1.5 text-xs font-medium rounded-md bg-orange-500 hover:bg-orange-600 disabled:opacity-40 text-white inline-flex items-center gap-1"
        >
          <Plus className="h-3.5 w-3.5" />
          <span>{pending ? 'Adding…' : 'Add domain'}</span>
        </button>
      </div>
      {error ? (
        <p className="max-w-md text-xs text-rose-600 dark:text-rose-400">
          {error}
        </p>
      ) : null}
      {added ? (
        <p className="max-w-md text-xs text-emerald-600 dark:text-emerald-400">
          {added} was added.{' '}
          {mode === 'auto'
            ? 'The platform is writing its records now — check the status in a moment.'
            : 'Now set the records it shows, and then check them.'}
        </p>
      ) : null}
    </form>
  );
}
