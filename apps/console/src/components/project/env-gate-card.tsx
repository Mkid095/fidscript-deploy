'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Plus, X } from 'lucide-react';

import type { BuildConfig } from '@/lib/api/resources';
import { saveEnvironmentGateAction } from '@/app/(project)/projects/[projectId]/deployments/actions';

/**
 * The environment gate, and the operator's own requirements.
 *
 * The gate says what a missing required variable may do to a deployment:
 * stop it, warn, or stand down. The requirements say which variables a
 * deployment may not proceed without — the names only, because the values
 * are set in the environment step and encrypted on the platform, never
 * stored next to a name. A deployment reads both before it builds, and a
 * miss under the fail gate stops it there, naming the variable.
 */

type Gate = 'fail' | 'warn' | 'off';

const GATES: Array<{ value: Gate; label: string; hint: string }> = [
  {
    value: 'fail',
    label: 'Stop the build',
    hint: 'A missing required variable stops the deployment, naming it, before anything is built.',
  },
  {
    value: 'warn',
    label: 'Warn and proceed',
    hint: 'The deployment runs, and the log says which required variable it is missing.',
  },
  {
    value: 'off',
    label: 'Stand down',
    hint: 'The repository-discovered checks no longer block. Your own requirements below still bind.',
  },
];

export function EnvironmentGateCard({
  projectId,
  buildConfig,
}: {
  projectId: string;
  buildConfig: BuildConfig | null;
}) {
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const router = useRouter();

  const [gate, setGate] = useState<Gate>(
    buildConfig?.envGate === 'warn' || buildConfig?.envGate === 'off'
      ? buildConfig.envGate
      : 'fail',
  );
  const [required, setRequired] = useState<string[]>(
    buildConfig?.requiredEnvVars ?? [],
  );
  const [adding, setAdding] = useState('');

  const addRequired = () => {
    const key = adding.trim().toUpperCase();
    if (!key || required.includes(key)) return;
    setRequired([...required, key]);
    setAdding('');
  };

  const save = () => {
    setError(null);
    startTransition(async () => {
      const result = await saveEnvironmentGateAction(projectId, {
        envGate: gate,
        requiredEnvVars: required,
      });
      if (result.error) setError(result.error);
      else router.refresh();
    });
  };

  const inputClass =
    'w-full px-3 py-2 text-xs font-mono rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-orange-500/40';

  return (
    <section className="flex flex-col justify-between gap-4 rounded-lg border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-zinc-900/40">
      <div>
        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          Environment gate
        </h2>
        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          What a deployment does when a required variable is not set. The
          platform reads the repository&rsquo;s own declarations, and these
          rules decide what a miss may do.
        </p>
      </div>

      <div className="space-y-2">
        {GATES.map((option) => (
          <label
            key={option.value}
            className={`flex cursor-pointer items-start gap-3 rounded-md border px-3 py-2.5 transition-colors ${
              gate === option.value
                ? 'border-orange-500/50 bg-orange-500/5'
                : 'border-zinc-200 dark:border-zinc-800'
            }`}
          >
            <input
              type="radio"
              name="env-gate"
              checked={gate === option.value}
              onChange={() => setGate(option.value)}
              className="mt-0.5 accent-orange-500"
            />
            <span className="min-w-0">
              <span className="block text-xs font-medium text-zinc-900 dark:text-zinc-100">
                {option.label}
              </span>
              <span className="block text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                {option.hint}
              </span>
            </span>
          </label>
        ))}
      </div>

      <div>
        <label
          htmlFor="env-required"
          className="mb-1 block text-xs font-medium text-zinc-700 dark:text-zinc-300"
        >
          Required variables
        </label>
        <p className="mb-2 text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
          The names a deployment may not run without. Binds in every gate
          mode, including stand-down.
        </p>
        {required.length > 0 ? (
          <div className="mb-2 flex flex-wrap gap-1.5">
            {required.map((key) => (
              <span
                key={key}
                className="inline-flex items-center gap-1 rounded-md border border-zinc-200 bg-zinc-50 px-2 py-1 font-mono text-[11px] text-zinc-700 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300"
              >
                {key}
                <button
                  type="button"
                  aria-label={`Remove ${key}`}
                  onClick={() =>
                    setRequired(required.filter((entry) => entry !== key))
                  }
                  className="text-zinc-400 hover:text-rose-600 dark:hover:text-rose-400"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
          </div>
        ) : null}
        <div className="flex items-center gap-2">
          <input
            id="env-required"
            type="text"
            value={adding}
            onChange={(event) => setAdding(event.target.value.toUpperCase())}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                addRequired();
              }
            }}
            placeholder="DATABASE_URL"
            autoComplete="off"
            className={`${inputClass} min-w-0 flex-1`}
          />
          <button
            type="button"
            onClick={addRequired}
            disabled={!adding.trim()}
            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-zinc-200 px-3 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-40 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden />
            Add
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={save}
          disabled={pending}
          className="rounded-md bg-orange-500 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-orange-600 disabled:opacity-50"
        >
          Save the gate
        </button>
      </div>

      {error ? (
        <p className="text-xs text-rose-600 dark:text-rose-400">{error}</p>
      ) : null}
    </section>
  );
}
