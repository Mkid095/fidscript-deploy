'use client';

import { useState, useTransition } from 'react';
import { Plus, Trash2 } from 'lucide-react';

import { Badge, ErrorState } from '@/components/ui/feedback';
import type { AlertRule, NotificationChannel } from '@/lib/api/monitoring';

import {
  createAlertRuleAction,
  deleteAlertRuleAction,
} from '@/app/(project)/projects/[projectId]/monitoring/actions';

/**
 * The rules that say when to speak up.
 *
 * A rule is a number and a line: *when this metric goes above that, say
 * so*. It is the project's own rule — not a platform-wide one.
 */
export function AlertRulesPanel({
  projectId,
  rules,
  channels,
}: {
  projectId: string;
  rules: AlertRule[];
  channels: NotificationChannel[];
}) {
  const [name, setName] = useState('');
  const [metric, setMetric] = useState('cpu_percent');
  const [condition, setCondition] = useState<'above' | 'below' | 'equals'>(
    'above',
  );
  const [threshold, setThreshold] = useState('80');
  const [severity, setSeverity] = useState<'critical' | 'warning' | 'info'>(
    'warning',
  );
  const [channel, setChannel] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const create = () => {
    setError(null);
    startTransition(async () => {
      const result = await createAlertRuleAction(projectId, {
        name: name.trim(),
        metric: metric.trim(),
        condition,
        threshold: Number(threshold),
        severity,
        channels: channel ? [channel] : [],
      });
      if (result.error) setError(result.error);
      else {
        setName('');
        setThreshold('80');
      }
    });
  };

  const remove = (ruleId: string) => {
    setError(null);
    startTransition(async () => {
      const result = await deleteAlertRuleAction(projectId, ruleId);
      if (result.error) setError(result.error);
    });
  };

  const selectClass =
    'w-full px-2.5 py-1.5 text-xs rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950';
  const inputClass =
    'w-full px-3 py-1.5 text-xs rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950';

  return (
    <section className="p-6 rounded-lg border border-zinc-200 dark:border-zinc-800/80 bg-white dark:bg-zinc-900/40 space-y-5">
      <div>
        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          The rules
        </h2>
        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          When this project speaks up, and how loudly.
        </p>
      </div>

      {rules.length === 0 ? (
        <div className="p-4 rounded-md border border-dashed border-zinc-200 dark:border-zinc-800 text-xs text-zinc-500 dark:text-zinc-400">
          No rules yet. A rule is a number and a line: when this metric goes
          above that, say so.
        </div>
      ) : (
        <div className="divide-y divide-zinc-200 dark:divide-zinc-800/80 border border-zinc-200 dark:border-zinc-800 rounded-md">
          {rules.map((rule) => {
            const target = channels.find((entry) =>
              rule.channels.includes(entry.id),
            );
            return (
              <div
                key={rule.id}
                className="px-4 py-3 flex items-center justify-between gap-3 text-xs"
              >
                <div className="min-w-0">
                  <div className="font-semibold text-zinc-900 dark:text-zinc-100 truncate">
                    {rule.name}
                  </div>
                  <div className="mt-0.5 font-mono text-zinc-500 dark:text-zinc-400 tabular-nums truncate">
                    {rule.metric} {rule.condition} {rule.threshold}
                    {rule.durationSeconds ? ` for ${rule.durationSeconds}s` : ''}
                    {target ? ` → ${target.name}` : ''}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <Badge
                    tone={
                      rule.severity === 'critical'
                        ? 'danger'
                        : rule.severity === 'warning'
                          ? 'warning'
                          : 'info'
                    }
                  >
                    {rule.severity}
                  </Badge>
                  <button
                    type="button"
                    onClick={() => remove(rule.id)}
                    disabled={pending}
                    className="p-1.5 text-zinc-400 hover:text-rose-600 dark:hover:text-rose-400 disabled:opacity-40"
                    aria-label={`Remove rule ${rule.name}`}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <form
        onSubmit={(event) => {
          event.preventDefault();
          create();
        }}
        className="pt-3 border-t border-zinc-200 dark:border-zinc-800/80 space-y-4"
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400 mb-1">
              Name
            </label>
            <input
              type="text"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="High CPU ceiling"
              className={inputClass}
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400 mb-1">
              Metric
            </label>
            <select
              value={metric}
              onChange={(event) => setMetric(event.target.value)}
              className={`${selectClass} font-mono`}
            >
              <option value="cpu_percent">cpu_percent</option>
              <option value="memory_bytes">memory_bytes</option>
              <option value="request_rate">request_rate</option>
              <option value="error_rate">error_rate</option>
            </select>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div>
            <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400 mb-1">
              When
            </label>
            <select
              value={condition}
              onChange={(event) =>
                setCondition(event.target.value as 'above' | 'below' | 'equals')
              }
              className={selectClass}
            >
              <option value="above">Goes above</option>
              <option value="below">Drops below</option>
              <option value="equals">Equals</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400 mb-1">
              Threshold
            </label>
            <input
              type="number"
              value={threshold}
              onChange={(event) => setThreshold(event.target.value)}
              className={`${inputClass} font-mono tabular-nums`}
            />
          </div>
          <div>
            <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400 mb-1">
              How loudly
            </label>
            <select
              value={severity}
              onChange={(event) =>
                setSeverity(event.target.value as 'critical' | 'warning' | 'info')
              }
              className={selectClass}
            >
              <option value="critical">Critical</option>
              <option value="warning">Warning</option>
              <option value="info">Information</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400 mb-1">
              Where it goes
            </label>
            <select
              value={channel}
              onChange={(event) => setChannel(event.target.value)}
              className={selectClass}
            >
              <option value="">
                {channels.length === 0 ? 'None yet' : 'Nowhere yet'}
              </option>
              {channels.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        {error ? <ErrorState message={error} /> : null}

        <button
          type="submit"
          disabled={!name.trim() || pending}
          className="px-4 py-2 text-xs font-medium rounded-md bg-orange-500 hover:bg-orange-600 disabled:opacity-40 text-white inline-flex items-center gap-1.5"
        >
          <Plus className="h-3.5 w-3.5" />
          <span>{pending ? 'Making…' : 'Make the rule'}</span>
        </button>
      </form>
    </section>
  );
}
