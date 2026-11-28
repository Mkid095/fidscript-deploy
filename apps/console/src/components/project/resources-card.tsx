'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';

import type { BuildConfig } from '@/lib/api/resources';
import {
  applyBuildConfigAction,
  saveBuildResourcesAction,
} from '@/app/(project)/projects/[projectId]/deployments/actions';

/**
 * The application's resource ceilings.
 *
 * The host runs every project on it, so each application's container has a
 * ceiling: how much memory it may take and how much CPU it may claim. When
 * a ceiling is unset the platform's own default stands (512 MB, one core).
 * A saved change binds the next deploy; "Apply now" re-runs the running
 * image under the new ceiling.
 */
export function ResourcesCard({
  projectId,
  buildConfig,
}: {
  projectId: string;
  buildConfig: BuildConfig | null;
}) {
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const router = useRouter();

  const defaultMemory = 512;
  const defaultCpuCores = 1;

  const [memory, setMemory] = useState<string>(
    buildConfig?.memoryLimitMb ? String(buildConfig.memoryLimitMb) : '',
  );
  const [cpu, setCpu] = useState<string>(
    buildConfig?.cpuLimitMillicpu
      ? String(buildConfig.cpuLimitMillicpu / 1000)
      : '',
  );

  const save = () => {
    setError(null);
    const memoryMb = memory.trim() ? Number(memory) : undefined;
    const cpuMillicpu = cpu.trim() ? Math.round(Number(cpu) * 1000) : undefined;
    startTransition(async () => {
      const result = await saveBuildResourcesAction(projectId, {
        memoryLimitMb: memoryMb,
        cpuLimitMillicpu: cpuMillicpu,
      });
      if (result.error) setError(result.error);
      else router.refresh();
    });
  };

  const applyNow = () => {
    setError(null);
    startTransition(async () => {
      const result = await applyBuildConfigAction(projectId);
      if (result.error) setError(result.error);
      else router.refresh();
    });
  };

  const inputClass =
    'w-full px-3 py-2 text-xs font-mono tabular-nums rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-orange-500/40';

  return (
    <section className="flex flex-col justify-between gap-4 rounded-lg border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-zinc-900/40">
      <div>
        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          Resources
        </h2>
        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          The container&rsquo;s ceilings. Saved changes bind the next deploy;
          apply now restarts the running image.
        </p>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div>
          <label
            htmlFor="resource-memory"
            className="mb-1 block text-xs font-medium text-zinc-700 dark:text-zinc-300"
          >
            Memory limit (MB)
          </label>
          <input
            id="resource-memory"
            type="number"
            min={128}
            step={128}
            value={memory}
            placeholder={String(defaultMemory)}
            onChange={(event) => setMemory(event.target.value)}
            className={inputClass}
          />
        </div>
        <div>
          <label
            htmlFor="resource-cpu"
            className="mb-1 block text-xs font-medium text-zinc-700 dark:text-zinc-300"
          >
            CPU limit (cores)
          </label>
          <input
            id="resource-cpu"
            type="number"
            min={0.05}
            step={0.25}
            value={cpu}
            placeholder={String(defaultCpuCores)}
            onChange={(event) => setCpu(event.target.value)}
            className={inputClass}
          />
        </div>
      </div>

      <p className="text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
        Unset fields keep the platform default — {defaultMemory} MB,{' '}
        {defaultCpuCores} core.
      </p>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={save}
          disabled={pending}
          className="rounded-md bg-orange-500 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-orange-600 disabled:opacity-50"
        >
          Save the ceilings
        </button>
        <button
          type="button"
          onClick={applyNow}
          disabled={pending}
          className="rounded-md border border-zinc-200 px-3.5 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-800"
        >
          Apply now
        </button>
      </div>

      {error ? (
        <p className="text-xs text-rose-600 dark:text-rose-400">{error}</p>
      ) : null}
    </section>
  );
}
