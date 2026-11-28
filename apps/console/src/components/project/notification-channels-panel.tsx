'use client';

import { useState, useTransition } from 'react';
import { Plus, Trash2 } from 'lucide-react';

import { Badge, ErrorState } from '@/components/ui/feedback';
import type { NotificationChannel } from '@/lib/api/monitoring';

import {
  createNotificationChannelAction,
  deleteNotificationChannelAction,
} from '@/app/(project)/projects/[projectId]/monitoring/actions';

/**
 * Where the word goes.
 *
 * An email address, a Slack webhook or any URL — the places this project's
 * alerts are sent to.
 */
export function NotificationChannelsPanel({
  projectId,
  channels,
}: {
  projectId: string;
  channels: NotificationChannel[];
}) {
  const [name, setName] = useState('');
  const [type, setType] = useState<'email' | 'slack' | 'webhook'>('email');
  const [target, setTarget] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const create = () => {
    setError(null);
    startTransition(async () => {
      const config: Record<string, string> =
        type === 'email'
          ? { email: target.trim() }
          : type === 'slack'
            ? { webhookUrl: target.trim() }
            : { url: target.trim() };

      const result = await createNotificationChannelAction(projectId, {
        name: name.trim(),
        type,
        config,
      });
      if (result.error) setError(result.error);
      else {
        setName('');
        setTarget('');
      }
    });
  };

  const remove = (channelId: string) => {
    setError(null);
    startTransition(async () => {
      const result = await deleteNotificationChannelAction(
        projectId,
        channelId,
      );
      if (result.error) setError(result.error);
    });
  };

  const inputClass =
    'w-full px-3 py-1.5 text-xs rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950';

  return (
    <section className="p-6 rounded-lg border border-zinc-200 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/40 space-y-5">
      <div>
        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          Where it goes
        </h2>
        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          The places this project&apos;s alerts are sent to.
        </p>
      </div>

      {channels.length === 0 ? (
        <div className="p-4 rounded-md border border-dashed border-zinc-200 dark:border-zinc-800 text-xs text-zinc-500 dark:text-zinc-400">
          Nowhere yet — add an Email, Slack, or Webhook target below.
        </div>
      ) : (
        <div className="divide-y divide-zinc-200 dark:divide-zinc-800/80 border border-zinc-200 dark:border-zinc-800 rounded-md">
          {channels.map((entry) => (
            <div key={entry.id} className="px-4 py-3 text-xs">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0 flex items-center gap-2">
                  <span className="font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                    {entry.name}
                  </span>
                  <Badge tone="neutral">{entry.type}</Badge>
                </div>
                <button
                  type="button"
                  onClick={() => remove(entry.id)}
                  disabled={pending}
                  className="p-1.5 text-zinc-400 hover:text-rose-600 dark:hover:text-rose-400 disabled:opacity-40"
                  aria-label={`Remove channel ${entry.name}`}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="mt-0.5 font-mono text-zinc-500 dark:text-zinc-400 truncate">
                {Object.values(entry.config ?? {})[0] ?? '—'}
              </div>
            </div>
          ))}
        </div>
      )}

      <form
        onSubmit={(event) => {
          event.preventDefault();
          create();
        }}
        className="pt-3 border-t border-zinc-200 dark:border-zinc-800/80 space-y-3"
      >
        <div>
          <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400 mb-1">
            Name
          </label>
          <input
            type="text"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Ops Email"
            className={inputClass}
          />
        </div>

        <div>
          <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400 mb-1">
            Kind
          </label>
          <select
            value={type}
            onChange={(event) =>
              setType(event.target.value as 'email' | 'slack' | 'webhook')
            }
            className={`${inputClass} font-mono`}
          >
            <option value="email">Email</option>
            <option value="slack">Slack</option>
            <option value="webhook">Webhook</option>
          </select>
        </div>

        <div>
          <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400 mb-1">
            {type === 'email'
              ? 'Email address'
              : type === 'slack'
                ? 'Slack webhook URL'
                : 'Target endpoint URL'}
          </label>
          <input
            type="text"
            value={target}
            onChange={(event) => setTarget(event.target.value)}
            placeholder={
              type === 'email'
                ? 'team@example.com'
                : 'https://hooks.example.com/…'
            }
            className={`${inputClass} font-mono`}
          />
        </div>

        {error ? <ErrorState message={error} /> : null}

        <button
          type="submit"
          disabled={!name.trim() || !target.trim() || pending}
          className="px-4 py-2 text-xs font-medium rounded-md bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950 hover:bg-zinc-800 dark:hover:bg-zinc-200 disabled:opacity-40 inline-flex items-center gap-1.5"
        >
          <Plus className="h-3.5 w-3.5" />
          <span>{pending ? 'Adding…' : 'Add the channel'}</span>
        </button>
      </form>
    </section>
  );
}
