'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';

import type { BuildConfig } from '@/lib/api/resources';
import { saveBuildStrategyAction } from '@/app/(project)/projects/[projectId]/deployments/actions';

/**
 * How a project's versions replace each other in production, and the
 * blue-green gates that come with it.
 *
 * 'recreate' is the hard cut — the old container is torn down as the new
 * one starts, and downtime is expected. 'blue_green' runs the next version
 * as an unrouted candidate next to production, verifies it in isolation,
 * and only then flips the traffic while the old version is drained and
 * kept for a rollback window. A saved choice binds the NEXT deployment;
 * the one in flight finishes under the doctrine it started under.
 */
export function StrategyCard({
  projectId,
  buildConfig,
}: {
  projectId: string;
  buildConfig: BuildConfig | null;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const [strategy, setStrategy] = useState<string>(
    buildConfig?.strategy ?? 'recreate',
  );
  const [autoPromote, setAutoPromote] = useState<boolean>(
    buildConfig?.autoPromote ?? true,
  );
  const [autoRollback, setAutoRollback] = useState<boolean>(
    buildConfig?.autoRollback ?? true,
  );
  const [drainSeconds, setDrainSeconds] = useState<string>(
    buildConfig?.drainSeconds ? String(buildConfig.drainSeconds) : '',
  );
  const [rollbackWindowMinutes, setRollbackWindowMinutes] = useState<string>(
    buildConfig?.rollbackWindowMinutes
      ? String(buildConfig.rollbackWindowMinutes)
      : '',
  );
  const [resourceGuard, setResourceGuard] = useState<string>(
    buildConfig?.resourceGuard ?? 'wait',
  );
  const [migrateCommand, setMigrateCommand] = useState<string>(
    buildConfig?.migrateCommand ?? '',
  );
  const [verifyCommand, setVerifyCommand] = useState<string>(
    buildConfig?.verifyCommand ?? '',
  );

  const blueGreen = strategy === 'blue_green';
  const inputClass =
    'w-full px-3 py-2 text-xs font-mono tabular-nums rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-orange-500/40';
  const labelClass = 'block text-[11px] font-medium text-zinc-600 dark:text-zinc-400 mb-1';

  const save = () => {
    setError(null);
    startTransition(async () => {
      const result = await saveBuildStrategyAction(projectId, {
        strategy,
        autoPromote,
        autoRollback,
        resourceGuard,
        drainSeconds: drainSeconds.trim() ? Number(drainSeconds) : undefined,
        rollbackWindowMinutes: rollbackWindowMinutes.trim()
          ? Number(rollbackWindowMinutes)
          : undefined,
        migrateCommand: migrateCommand.trim(),
        verifyCommand: verifyCommand.trim(),
      });
      if (result.error) setError(result.error);
      else router.refresh();
    });
  };

  return (
    <section className="flex flex-col justify-between gap-4 rounded-lg border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-zinc-900/40">
      <div>
        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          Deployment strategy
        </h2>
        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          How new versions replace the live one. A saved change binds the next
          deploy.
        </p>
      </div>

      <div className="space-y-4">
        {/* The two doctrines */}
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => setStrategy('recreate')}
            className={
              'rounded-md border px-3 py-2 text-left text-xs ' +
              (strategy === 'recreate'
                ? 'border-orange-500 bg-orange-50 dark:bg-orange-500/10 text-zinc-900 dark:text-zinc-100'
                : 'border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-400 hover:border-zinc-300')
            }
          >
            <span className="block font-semibold">Recreate</span>
            <span className="text-[11px] opacity-80">
              Stop the old, start the new. Downtime expected.
            </span>
          </button>
          <button
            type="button"
            onClick={() => setStrategy('blue_green')}
            className={
              'rounded-md border px-3 py-2 text-left text-xs ' +
              (blueGreen
                ? 'border-orange-500 bg-orange-50 dark:bg-orange-500/10 text-zinc-900 dark:text-zinc-100'
                : 'border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-400 hover:border-zinc-300')
            }
          >
            <span className="block font-semibold">Blue-green</span>
            <span className="text-[11px] opacity-80">
              Verify a candidate, then flip traffic. No interruption.
            </span>
          </button>
        </div>

        {blueGreen && (
          <div className="space-y-4 rounded-md border border-zinc-200 p-4 dark:border-zinc-800">
            <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
              Blue-green runs the candidate next to production, verifies it,
              then switches traffic while the old version is drained and kept.
            </p>

            {/* Toggles */}
            <div className="grid grid-cols-2 gap-3">
              <label className="flex items-center gap-2 text-xs text-zinc-700 dark:text-zinc-300">
                <input
                  type="checkbox"
                  checked={autoPromote}
                  onChange={(e) => setAutoPromote(e.target.checked)}
                  className="accent-orange-500"
                />
                Auto-promote
              </label>
              <label className="flex items-center gap-2 text-xs text-zinc-700 dark:text-zinc-300">
                <input
                  type="checkbox"
                  checked={autoRollback}
                  onChange={(e) => setAutoRollback(e.target.checked)}
                  className="accent-orange-500"
                />
                Auto-rollback
              </label>
            </div>

            {/* Numbers */}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <span className={labelClass}>Drain (s)</span>
                <input
                  className={inputClass}
                  inputMode="numeric"
                  placeholder="30"
                  value={drainSeconds}
                  onChange={(e) => setDrainSeconds(e.target.value)}
                />
              </div>
              <div>
                <span className={labelClass}>Rollback window (min)</span>
                <input
                  className={inputClass}
                  inputMode="numeric"
                  placeholder="30"
                  value={rollbackWindowMinutes}
                  onChange={(e) => setRollbackWindowMinutes(e.target.value)}
                />
              </div>
            </div>

            {/* Resource guard */}
            <div>
              <span className={labelClass}>On host resource pressure</span>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setResourceGuard('wait')}
                  className={
                    'rounded-md border px-2 py-1.5 text-[11px] ' +
                    (resourceGuard === 'wait'
                      ? 'border-orange-500 bg-orange-50 dark:bg-orange-500/10'
                      : 'border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-400')
                  }
                >
                  Wait &amp; retry
                </button>
                <button
                  type="button"
                  onClick={() => setResourceGuard('fail')}
                  className={
                    'rounded-md border px-2 py-1.5 text-[11px] ' +
                    (resourceGuard === 'fail'
                      ? 'border-orange-500 bg-orange-50 dark:bg-orange-500/10'
                      : 'border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-400')
                  }
                >
                  Fail the deploy
                </button>
              </div>
            </div>

            {/* Commands */}
            <div>
              <span className={labelClass}>
                Expand-phase command (database, before readiness)
              </span>
              <input
                className={inputClass}
                placeholder="e.g. npx prisma migrate deploy"
                value={migrateCommand}
                onChange={(e) => setMigrateCommand(e.target.value)}
              />
            </div>
            <div>
              <span className={labelClass}>Smoke test command (after healthy)</span>
              <input
                className={inputClass}
                placeholder="e.g. curl -fs http://localhost:3000/health"
                value={verifyCommand}
                onChange={(e) => setVerifyCommand(e.target.value)}
              />
            </div>
          </div>
        )}

        <div className="flex items-center justify-between gap-3">
          <span className="text-[11px] text-zinc-400">
            {pending ? 'Saving…' : ''}
          </span>
          <button
            type="button"
            onClick={save}
            disabled={pending}
            className="rounded-md bg-zinc-900 px-4 py-2 text-xs font-semibold text-white hover:bg-zinc-700 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-white"
          >
            Save strategy
          </button>
        </div>

        {error && (
          <p className="text-[11px] text-red-600 dark:text-red-400">{error}</p>
        )}
      </div>
    </section>
  );
}
