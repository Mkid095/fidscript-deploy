import {
  CARD,
  P,
  SUB,
  TITLE,
} from './email-design';
import type { EmailAnalytics } from '@/lib/api/email';

/**
 * The outbound volume — what the platform actually counted.
 *
 * The overview endpoint has no per-day series, so there is no chart here:
 * the totals it returns are the whole of it, and a total it has not
 * measured is not painted.
 */
export function EmailVolumeCard({
  analytics,
}: {
  analytics: EmailAnalytics | null;
}) {
  const total = analytics?.total ?? 0;
  const rangeDays = analytics?.rangeDays ?? 0;

  const breakdown: Array<{ label: string; value: number; tone: string }> =
    total > 0
      ? [
          {
            label: 'sent',
            value: analytics!.byStatus.sent,
            tone: 'text-zinc-900 dark:text-zinc-100',
          },
          {
            label: 'delivered',
            value: analytics!.byStatus.delivered,
            tone: 'text-emerald-600 dark:text-emerald-400',
          },
          {
            label: 'bounced',
            value: analytics!.byStatus.bounced,
            tone:
              analytics!.byStatus.bounced > 0
                ? 'text-rose-600 dark:text-rose-400'
                : 'text-zinc-500 dark:text-zinc-400',
          },
        ]
      : [];

  const waiting: Array<{ label: string; value: number }> =
    total === 0
      ? (['queued', 'processing'] as const)
          .map((key) => ({ label: key, value: analytics?.byStatus[key] ?? 0 }))
          .filter((entry) => entry.value > 0)
      : [];

  return (
    <section className={`${CARD} ${P}`}>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className={TITLE}>Outbound volume</h2>
          <p className={`mt-0.5 ${SUB}`}>
            {rangeDays > 0
              ? `Transactional messages, as the platform counted them in the last ${rangeDays} day${rangeDays === 1 ? '' : 's'}.`
              : 'Transactional messages, as the platform counted them.'}
          </p>
        </div>
        {total > 0 ? (
          <div className="text-right font-mono tabular-nums text-xs">
            <div className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">
              {total}
            </div>
            <div className="text-zinc-500 dark:text-zinc-400">
              message{total === 1 ? '' : 's'}
            </div>
          </div>
        ) : null}
      </div>

      {total > 0 ? (
        <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2">
          {breakdown.map((entry) => (
            <div
              key={entry.label}
              className="flex items-baseline gap-1.5 text-xs"
            >
              <span
                className={`font-mono tabular-nums font-semibold ${entry.tone}`}
              >
                {entry.value}
              </span>
              <span className="text-zinc-500 dark:text-zinc-400">
                {entry.label}
              </span>
            </div>
          ))}
        </div>
      ) : waiting.length > 0 ? (
        <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2">
          {waiting.map((entry) => (
            <div key={entry.label} className="flex items-baseline gap-1.5 text-xs">
              <span className="font-mono tabular-nums font-semibold text-orange-600 dark:text-orange-400">
                {entry.value}
              </span>
              <span className="text-zinc-500 dark:text-zinc-400">
                {entry.label}
              </span>
            </div>
          ))}
        </div>
      ) : (
        <p className={`mt-4 ${SUB}`}>
          Nothing has gone through yet — the totals fill in as the project
          sends mail.
        </p>
      )}
    </section>
  );
}
