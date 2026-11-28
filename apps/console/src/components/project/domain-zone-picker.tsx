'use client';

import { useEffect, useState, useTransition } from 'react';

import { browserApi } from '@/lib/api/browser';

import { addDomainAction } from '@/app/(project)/projects/[projectId]/domains/actions';

interface Zone {
  id: string;
  name: string;
  status: string;
}

/**
 * The domain, out of the account that holds it.
 *
 * The zones in the connected account are scanned, and the person picks the
 * one they want — then whether the application answers on the domain itself
 * or on a subdomain of it.
 *
 * With the account connected, the platform writes the records itself.
 */
export function DomainZonePicker({ projectId }: { projectId: string }) {
  const [zones, setZones] = useState<Zone[]>([]);
  const [zone, setZone] = useState('');
  const [kind, setKind] = useState<'domain' | 'subdomain'>('domain');
  const [subdomain, setSubdomain] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<string | null>(null);
  const [added, setAdded] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    let cancelled = false;

    browserApi
      .get<{ zones?: Zone[] }>(
        `/projects/${projectId}/domains/connect-cloudflare/zones`,
      )
      .then((response) => {
        if (cancelled) return;
        const found = response.zones ?? [];
        setZones(found);
        if (found[0]) setZone(found[0].name);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(
            err instanceof Error ? err.message : 'The zones could not be read.',
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [projectId]);

  const domain =
    kind === 'domain' ? zone : subdomain ? `${subdomain}.${zone}` : '';

  const submit = (takeOver: boolean) => {
    setError(null);
    setConflict(null);
    setAdded(null);
    startTransition(async () => {
      const result = await addDomainAction(projectId, {
        domain,
        type: ['DEPLOYMENT'],
        mode: 'auto',
        takeOver,
      });
      if (result.conflict) {
        setConflict(result.error ?? 'The name is assigned to another project.');
        return;
      }
      if (result.error) setError(result.error);
      else setAdded(domain);
    });
  };

  const add = () => submit(false);

  if (loading) {
    return (
      <p className="px-1 py-6 text-xs text-zinc-500 dark:text-zinc-400">
        Looking at your domains…
      </p>
    );
  }

  if (zones.length === 0) {
    return (
      <p className="px-1 py-6 text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
        The connected account has no domains in it — or the token cannot see
        them. A domain has to be in the account for the platform to write its
        records.
      </p>
    );
  }

  return (
    <div className="max-w-xl space-y-4">
      <div>
        <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400 mb-1">
          The domain
        </label>
        <select
          value={zone}
          onChange={(event) => setZone(event.target.value)}
          className="w-full px-3 py-1.5 text-xs rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950"
        >
          {zones.map((entry) => (
            <option key={entry.id} value={entry.name}>
              {entry.name}
            </option>
          ))}
        </select>
      </div>

      <fieldset className="space-y-2">
        <legend className="text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
          What answers on it
        </legend>
        <label className="flex cursor-pointer items-start gap-2 p-3 rounded-md border border-zinc-200 dark:border-zinc-800">
          <input
            type="radio"
            name="kind"
            className="mt-0.5 size-3.5 accent-orange-500"
            checked={kind === 'domain'}
            onChange={() => setKind('domain')}
          />
          <span>
            <span className="block text-xs font-medium text-zinc-900 dark:text-zinc-100">
              The domain itself
            </span>
            <span className="mt-0.5 block text-xs text-zinc-500 dark:text-zinc-400">
              {zone} answers for the application.
            </span>
          </span>
        </label>
        <label className="flex cursor-pointer items-start gap-2 p-3 rounded-md border border-zinc-200 dark:border-zinc-800">
          <input
            type="radio"
            name="kind"
            className="mt-0.5 size-3.5 accent-orange-500"
            checked={kind === 'subdomain'}
            onChange={() => setKind('subdomain')}
          />
          <span>
            <span className="block text-xs font-medium text-zinc-900 dark:text-zinc-100">
              A subdomain of it
            </span>
            <span className="mt-0.5 block text-xs text-zinc-500 dark:text-zinc-400">
              The domain stays free for something else.
            </span>
          </span>
        </label>
      </fieldset>

      {kind === 'subdomain' ? (
        <div>
          <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400 mb-1">
            The subdomain
          </label>
          <input
            type="text"
            placeholder="app"
            value={subdomain}
            onChange={(event) => setSubdomain(event.target.value)}
            className="w-full px-3 py-1.5 text-xs rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950"
          />
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            The application will answer on {subdomain || '…'}.{zone}
          </p>
        </div>
      ) : null}

      {conflict ? (
        <div className="space-y-2 p-3 rounded-md border border-amber-500/40 bg-amber-500/5">
          <p className="text-xs leading-relaxed text-zinc-700 dark:text-zinc-300">
            {conflict}
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => submit(true)}
              disabled={pending}
              className="px-3 py-1.5 text-xs font-medium rounded-md bg-rose-600 hover:bg-rose-700 disabled:opacity-40 text-white"
            >
              {pending ? 'Working…' : 'Take it over'}
            </button>
            <button
              type="button"
              onClick={() => setConflict(null)}
              className="px-3 py-1.5 text-xs font-medium rounded-md border border-zinc-200 dark:border-zinc-800 hover:bg-zinc-50 dark:hover:bg-zinc-800"
            >
              Keep it there
            </button>
          </div>
        </div>
      ) : null}
      {error ? (
        <p className="text-xs text-rose-600 dark:text-rose-400">{error}</p>
      ) : null}
      {added ? (
        <p className="p-3 rounded-md border border-emerald-500/40 bg-emerald-500/5 text-xs text-emerald-600 dark:text-emerald-400">
          {added} was added. The platform is writing its records now.
        </p>
      ) : null}

      {!conflict ? (
        <button
          type="button"
          onClick={add}
          disabled={!domain || pending}
          className="px-4 py-2 text-xs font-medium rounded-md bg-orange-500 hover:bg-orange-600 disabled:opacity-40 text-white"
        >
          {pending ? 'Adding…' : 'Add it'}
        </button>
      ) : null}
    </div>
  );
}
