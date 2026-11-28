'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { FileUp, X } from 'lucide-react';

import {
  checkSubdomainAvailableAction,
  type BuildPlan,
} from '@/app/(project)/projects/[projectId]/deployments/new/actions';

/** One environment-variable row, with the display state it carries. */
export interface EnvRow {
  id: number;
  key: string;
  value: string;
  /** A sensitive value renders hidden until Show is pressed. */
  sens: boolean;
  show: boolean;
}

// What a key may be made of. Kept deliberately broad so importing a real
// .env detects every variable — hyphens, dots and leading digits all occur
// in the wild — not just the shell-strict subset. The key still cannot be
// empty or contain whitespace.
const KEY_RE = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;
const SUB_RE = /^[a-z0-9]([a-z0-9-]{0,30}[a-z0-9])?$/;

export interface BuildOverrides {
  install: boolean;
  build: boolean;
  start: boolean;
  port: boolean;
}
export type OverrideKey = keyof BuildOverrides;

let nextRowId = 1;
export function newEnvRow(key = '', value = ''): EnvRow {
  return { id: nextRowId++, key, value, sens: true, show: false };
}

/** Parse pasted or imported `.env` text into rows. */
export function parseEnvText(text: string): Array<{ key: string; value: string }> {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#') && line.includes('='))
    .map((line) => {
      const eq = line.indexOf('=');
      return {
        key: line
          .slice(0, eq)
          .trim()
          .replace(/^export\s+/, '')
          .toUpperCase(),
        value: line.slice(eq + 1).trim().replace(/^["']|["']$/g, ''),
      };
    })
    .filter((pair) => KEY_RE.test(pair.key));
}

/** The platform domain the wizard's own addresses sit under. */
const PLATFORM_DOMAIN = process.env.NEXT_PUBLIC_PLATFORM_DOMAIN ?? 'fidscript.com';

/** The design's small input, for fields and selects alike. */
const FIELD =
  'w-full px-3 py-2 text-xs rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-orange-500/40';

/** One switch, the design's own. */
function DesignSwitch({
  on,
  label,
  onToggle,
  disabled,
}: {
  on: boolean;
  label: string;
  onToggle: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={onToggle}
      className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors disabled:cursor-not-allowed ${
        on ? 'bg-orange-500' : 'bg-zinc-300 dark:bg-zinc-700'
      }`}
    >
      <span
        className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
          on ? 'translate-x-4' : 'translate-x-0.5'
        }`}
      />
    </button>
  );
}

/**
 * What was detected, what to override, and what to send.
 *
 * The build plan is the platform's — the framework, the commands and the
 * port it found in the repository. Every one of them can be overridden,
 * and the environment rows take what the repository's own `.env.example`
 * asks for. A subdomain is checked as it is typed, so "taken" is said
 * before a deploy fails on it — never after.
 */
export function DeploymentConfigureStep({
  projectId,
  plan,
  envRows,
  onEnvRows,
  suggestions,
  onSuggestionsUsed,
  requiredKeys = [],
  envGate = 'fail',
  subdomain,
  onSubdomain,
  buildTarget,
  onBuildTarget,
  domains = [],
  domainId,
  onDomainId,
  overrides,
  onOverrides,
  overrideValues,
  onOverrideValues,
  onDeploy,
  registerDeploy,
  onBack,
  replaceWarning,
}: {
  projectId: string;
  plan: BuildPlan;
  envRows: EnvRow[];
  onEnvRows: (next: EnvRow[]) => void;
  /** The keys the repository's own .env.example asked for. */
  suggestions: string[];
  onSuggestionsUsed: () => void;
  /** The variables a deployment may not proceed without (names only). */
  requiredKeys?: string[];
  /** What a missing required variable may do: stop the build, or warn. */
  envGate?: 'fail' | 'warn' | 'off';
  subdomain: string;
  onSubdomain: (next: string) => void;
  /** The monorepo app this deployment builds, when the repository holds several. */
  buildTarget: string | null;
  onBuildTarget: (next: string | null) => void;
  /** The project's own domains — a name that is already the project's can answer here. */
  domains?: Array<{
    id: string;
    domain: string;
    dnsStatus: string;
    attached: boolean;
  }>;
  domainId: string | null;
  onDomainId: (next: string | null) => void;
  overrides: BuildOverrides;
  onOverrides: (next: BuildOverrides) => void;
  /** The typed values for the settings whose switches are on. */
  overrideValues: Record<OverrideKey, string>;
  onOverrideValues: (next: Record<OverrideKey, string>) => void;
  onDeploy: () => void;
  registerDeploy: (fn: () => void) => void;
  onBack: () => void;
  /** The project's live deployment, when this one takes its place. */
  replaceWarning?: React.ReactNode;
}) {
  const detected: Record<OverrideKey, string> = {
    install: plan.installCommand || 'npm install',
    build: plan.buildCommand,
    start: plan.startCommand,
    port: String(plan.port),
  };

  // ── The subdomain, checked while it is typed ────────────────────────────
  const [subState, setSubState] = useState<
    'idle' | 'checking' | 'ok' | 'taken' | 'invalid'
  >('idle');
  const [subReason, setSubReason] = useState<string | null>(null);
  useEffect(() => {
    const value = subdomain.trim().toLowerCase();
    if (!value) {
      setSubState('idle');
      setSubReason(null);
      return;
    }
    if (!SUB_RE.test(value)) {
      setSubState('invalid');
      setSubReason('Use lowercase letters, numbers and hyphens.');
      return;
    }
    setSubState('checking');
    setSubReason(null);
    let cancelled = false;
    const timer = setTimeout(async () => {
      const result = await checkSubdomainAvailableAction(projectId, value);
      if (cancelled) return;
      if (result.available) {
        setSubState('ok');
      } else {
        setSubState('taken');
        setSubReason(result.reason ?? 'That name is not available.');
      }
    }, 500);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [subdomain, projectId]);

  // ── The environment rows, and what is wrong with them ───────────────────
  const rowIssues = useMemo(() => {
    const seen = new Set<string>();
    return envRows.map((row) => {
      let issue = '';
      if (row.key || row.value) {
        if (!KEY_RE.test(row.key))
          issue = 'Use letters, numbers and _ . - — no spaces.';
        else if (seen.has(row.key)) issue = 'This name is already used.';
        else if (!row.value) issue = 'Add a value.';
      }
      if (row.key) seen.add(row.key);
      return issue;
    });
  }, [envRows]);

  const issueCount =
    rowIssues.filter(Boolean).length +
    (subState === 'taken' || subState === 'invalid' ? 1 : 0);

  // The variables the deployment may not proceed without, and which of them
  // still have no value. This is the gate's own business, mirrored here so
  // the operator sees the miss before pressing deploy: under 'fail' or
  // 'off' (where the operator requirements still bind) a miss stops the
  // build, so it stops the button too; under 'warn' the build runs and the
  // log says so, so the button stays open and the note is advisory.
  const unsetRequired = useMemo(
    () =>
      requiredKeys.filter(
        (key) =>
          !envRows.some((row) => row.key === key && row.value.trim() !== ''),
      ),
    [requiredKeys, envRows],
  );
  const envBlocks = envGate !== 'warn' && unsetRequired.length > 0;

  const canDeploy =
    issueCount === 0 &&
    !envBlocks &&
    subState !== 'checking' &&
    (subState !== 'invalid' || !subdomain.trim());

  const setRow = (id: number, patch: Partial<EnvRow>) =>
    onEnvRows(
      envRows.map((row) => (row.id === id ? { ...row, ...patch } : row)),
    );

  /** Open a row for each required variable that still has no value. */
  const setRequiredRows = () => {
    const blank = envRows.find((row) => !row.key && !row.value);
    addPairs(unsetRequired.map((key) => ({ key, value: '' })), blank);
  };

  /** Add rows for pasted or imported pairs, replacing one blank row. */
  const addPairs = (
    pairs: Array<{ key: string; value: string }>,
    blank?: EnvRow,
  ) => {
    const rows =
      blank && !blank.key && !blank.value
        ? envRows.filter((row) => row !== blank)
        : [...envRows];
    let added = 0;
    for (const pair of pairs) {
      const existing = rows.find((row) => row.key === pair.key);
      if (existing) existing.value = pair.value;
      else {
        rows.push(newEnvRow(pair.key, pair.value));
        added += 1;
      }
    }
    onEnvRows(rows);
    return added;
  };

  // ── Ctrl/Cmd+Enter deploys from here ────────────────────────────────────
  const deployRef = useRef<() => void>(() => {});
  deployRef.current = () => {
    if (canDeploy) onDeploy();
  };
  useEffect(() => registerDeploy(() => deployRef.current?.()), [
    registerDeploy,
  ]);
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
        event.preventDefault();
        deployRef.current?.();
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  return (
    <div className="space-y-5">
      {/* What was detected */}
      <div className="flex items-center justify-between rounded-md border border-zinc-200 px-4 py-3 text-xs dark:border-zinc-800">
        <span className="font-mono text-zinc-900 dark:text-zinc-100">
          {plan.runtime} · {plan.frameworkLabel}
          {plan.frameworkVersion ? ` ${plan.frameworkVersion}` : ''}
        </span>
        <span className="font-medium text-emerald-600 dark:text-emerald-400">
          {plan.monorepo ? 'monorepo' : 'Detected'}
        </span>
      </div>

      {/* Where it will answer */}
      <div>
        <label
          htmlFor="deploy-subdomain"
          className="mb-1.5 block text-xs font-medium text-zinc-700 dark:text-zinc-300"
        >
          Subdomain <span className="font-normal text-zinc-500">(optional)</span>
        </label>
        <div className="flex items-center gap-2">
          <div className="relative flex-1">
            <input
              id="deploy-subdomain"
              type="text"
              value={subdomain}
              onChange={(event) =>
                onSubdomain(event.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))
              }
              placeholder="the project's name"
              autoComplete="off"
              aria-invalid={subState === 'taken' || subState === 'invalid'}
              className={`${FIELD} pr-8`}
            />
            <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2">
              {subState === 'checking' ? (
                <span className="inline-block size-3.5 animate-spin rounded-full border-2 border-zinc-400 border-t-transparent" />
              ) : subState === 'ok' ? (
                <span className="text-emerald-500" aria-hidden>
                  ✓
                </span>
              ) : subState === 'taken' || subState === 'invalid' ? (
                <span className="text-xs text-rose-500">✕</span>
              ) : null}
            </span>
          </div>
          <span className="font-mono text-xs text-zinc-500">
            .apps.{PLATFORM_DOMAIN}
          </span>
        </div>
        <p className="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400">
          The deployment answers at{' '}
          <code className="font-mono">
            https://{subdomain.trim().toLowerCase() || '<name>'}
            .apps.{PLATFORM_DOMAIN}
          </code>
          {subState === 'invalid' || subState === 'taken' ? (
            <span className="text-rose-600 dark:text-rose-400">
              {' '}
              — {subReason}
            </span>
          ) : null}
        </p>
      </div>

      {/* A monorepo chooses its application */}
      {(plan.apps ?? []).length > 1 ? (
        <fieldset className="space-y-2">
          <legend className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
            This repository holds {(plan.apps ?? []).length} applications —
            which one is this deployment?
          </legend>
          {(plan.apps ?? []).map((app) => (
            <label
              key={app.path}
              className={`flex cursor-pointer items-start gap-2 rounded-md border p-3 ${
                (buildTarget ?? '') === app.path
                  ? 'border-orange-500/50 bg-orange-500/5'
                  : 'border-zinc-200 dark:border-zinc-800'
              }`}
            >
              <input
                type="radio"
                name="build-target"
                className="mt-0.5 size-3.5 accent-orange-500"
                checked={(buildTarget ?? '') === app.path}
                onChange={() => onBuildTarget(app.path)}
              />
              <span className="min-w-0">
                <span className="block truncate text-xs font-medium text-zinc-900 dark:text-zinc-100">
                  {app.name}
                </span>
                <span className="mt-0.5 block truncate text-[11px] text-zinc-500 dark:text-zinc-400">
                  {app.frameworkLabel} · {app.path}
                </span>
              </span>
            </label>
          ))}
          <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
            The others stay available after this deployment — the finish
            screen offers them.
          </p>
        </fieldset>
      ) : null}

      {/* A name the project already owns */}
      {domains.filter((entry) => !entry.attached).length > 0 ? (
        <div>
          <label
            htmlFor="deploy-domain"
            className="mb-1.5 block text-xs font-medium text-zinc-700 dark:text-zinc-300"
          >
            A name of the project&rsquo;s{' '}
            <span className="font-normal text-zinc-500">(optional)</span>
          </label>
          <select
            id="deploy-domain"
            value={domainId ?? ''}
            onChange={(event) => onDomainId(event.target.value || null)}
            className={FIELD}
          >
            <option value="">None — the deployment&rsquo;s own address is enough</option>
            {domains
              .filter((entry) => !entry.attached)
              .map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.domain}
                </option>
              ))}
          </select>
          <p className="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400">
            A domain that was added to this project — its records already
            written — answers for this deployment. The platform secures it
            with a certificate once the deployment is healthy.
          </p>
        </div>
      ) : null}

      {/* Build and output settings — the overrides */}
      <OverridesAccordion
        detected={detected}
        overrides={overrides}
        onOverrides={onOverrides}
        overrideValues={overrideValues}
        onOverrideValues={onOverrideValues}
      />

      {/* The required variables, when some still have no value */}
      {unsetRequired.length > 0 ? (
        <div
          className={`flex flex-wrap items-center justify-between gap-2 rounded-md border px-4 py-3 text-xs ${
            envBlocks
              ? 'border-rose-500/40 bg-rose-500/5'
              : 'border-amber-500/40 bg-amber-500/5'
          }`}
        >
          <p
            className={
              envBlocks
                ? 'text-rose-600 dark:text-rose-400'
                : 'text-zinc-900 dark:text-zinc-100'
            }
          >
            <span className="font-medium">
              {unsetRequired.length} required variable
              {unsetRequired.length === 1 ? '' : 's'}
            </span>{' '}
            {envBlocks ? 'unset — the deployment will not build' : 'unset — it will build, and the log will say so'}:
            <span className="ml-1 font-mono text-[11px]">
              {unsetRequired.slice(0, 4).join(', ')}
              {unsetRequired.length > 4 ? ', …' : ''}
            </span>
          </p>
          <button
            type="button"
            onClick={setRequiredRows}
            className="rounded-md border border-zinc-200 px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            Set them
          </button>
        </div>
      ) : null}

      {/* Environment variables */}
      <EnvSection
        rows={envRows}
        issues={rowIssues}
        suggestions={suggestions}
        onSuggestionsUsed={onSuggestionsUsed}
        setRow={setRow}
        addPairs={addPairs}
        onEnvRows={onEnvRows}
      />

      {replaceWarning}

      {/* The deploy bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-zinc-200 pt-4 dark:border-zinc-800/80">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onDeploy}
            disabled={!canDeploy}
            className="rounded-md bg-orange-500 px-6 py-2 text-xs font-medium text-white transition-colors hover:bg-orange-600 disabled:opacity-40"
          >
            Deploy
          </button>
          <button
            type="button"
            onClick={onBack}
            className="rounded-md border border-zinc-200 px-4 py-2 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-800"
          >
            Back
          </button>
        </div>
        <span
          className={`text-xs ${
            issueCount > 0 || envBlocks
              ? 'text-amber-600 dark:text-amber-400'
              : 'text-zinc-500 dark:text-zinc-400'
          }`}
        >
          {envBlocks
            ? 'Set the required variables to deploy.'
            : issueCount > 0
              ? `Fix ${issueCount} ${issueCount === 1 ? 'issue' : 'issues'} to continue.`
              : subState === 'checking'
                ? 'Checking the subdomain…'
                : ''}
        </span>
      </div>
    </div>
  );
}

/** The four build settings, each overridable with a switch. */
function OverridesAccordion({
  detected,
  overrides,
  onOverrides,
  overrideValues,
  onOverrideValues,
}: {
  detected: Record<OverrideKey, string>;
  overrides: BuildOverrides;
  onOverrides: (next: BuildOverrides) => void;
  overrideValues: Record<OverrideKey, string>;
  onOverrideValues: (next: Record<OverrideKey, string>) => void;
}) {
  const [open, setOpen] = useState(false);
  const anyOverridden = Object.values(overrides).some(Boolean);
  const rows: Array<[OverrideKey, string]> = [
    ['install', 'Install command'],
    ['build', 'Build command'],
    ['start', 'Start command'],
    ['port', 'Port'],
  ];

  /** What the input shows: the typed override, or the detected default. */
  const shown = (key: OverrideKey) =>
    overrides[key] ? (overrideValues[key] ?? detected[key]) : detected[key];

  return (
    <div className="overflow-hidden rounded-md border border-zinc-200 dark:border-zinc-800">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex w-full items-center justify-between px-4 py-3 text-xs font-medium text-zinc-900 hover:bg-zinc-50 dark:text-zinc-100 dark:hover:bg-zinc-900/50"
      >
        <span>Build and output settings</span>
        <span className="font-normal text-zinc-500">
          {anyOverridden ? 'overridden' : open ? 'Hide' : 'As detected'}
        </span>
      </button>
      {open ? (
        <div className="space-y-3 border-t border-zinc-200 bg-zinc-50/50 p-4 dark:border-zinc-800/80 dark:bg-zinc-950/50">
          {rows.map(([key, label]) => (
            <div key={key} className="flex items-end gap-3">
              <div className="grow">
                <label className="mb-1 block text-[11px] text-zinc-500 dark:text-zinc-400">
                  {label}
                </label>
                <input
                  type={key === 'port' ? 'number' : 'text'}
                  min={key === 'port' ? 1024 : undefined}
                  max={key === 'port' ? 65535 : undefined}
                  disabled={!overrides[key]}
                  value={shown(key)}
                  onChange={(event) =>
                    onOverrideValues({
                      ...overrideValues,
                      [key]: event.target.value,
                    })
                  }
                  className={`${FIELD} w-full font-mono ${overrides[key] ? '' : 'opacity-70'}`}
                />
              </div>
              <div className="flex items-center gap-2 pb-2">
                <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
                  Override
                </span>
                <DesignSwitch
                  on={overrides[key]}
                  label={`Override ${label}`}
                  onToggle={() => {
                    // Turning a switch on seeds the field with what was
                    // detected, so the override starts from the truth.
                    if (!overrides[key] && !overrideValues[key]) {
                      onOverrideValues({
                        ...overrideValues,
                        [key]: detected[key],
                      });
                    }
                    onOverrides({ ...overrides, [key]: !overrides[key] });
                  }}
                />
              </div>
            </div>
          ))}
          <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
            A setting left alone is what the repository says. An override is
            used exactly as typed — every build of this project runs it.
          </p>
        </div>
      ) : null}
    </div>
  );
}

/** The environment rows: paste, import, suggest, validate. */
function EnvSection({
  rows,
  issues,
  suggestions,
  onSuggestionsUsed,
  setRow,
  addPairs,
  onEnvRows,
}: {
  rows: EnvRow[];
  issues: string[];
  suggestions: string[];
  onSuggestionsUsed: () => void;
  setRow: (id: number, patch: Partial<EnvRow>) => void;
  addPairs: (
    pairs: Array<{ key: string; value: string }>,
    blank?: EnvRow,
  ) => number;
  onEnvRows: (next: EnvRow[]) => void;
}) {
  const [open, setOpen] = useState(true);
  const count = rows.filter((row) => row.key).length;

  return (
    <div className="rounded-md border border-zinc-200 p-4 dark:border-zinc-800 space-y-3">
      <div className="flex items-center justify-between">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="text-xs font-medium text-zinc-900 dark:text-zinc-100"
        >
          Environment variables ({count})
        </button>
      </div>

      {open ? (
        <>
          {suggestions.length > 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-orange-500/40 bg-orange-500/5 px-3 py-2">
              <p className="text-xs text-zinc-900 dark:text-zinc-100">
                Found <span className="font-medium">.env.example</span> with{' '}
                {suggestions.length} variable
                {suggestions.length === 1 ? '' : 's'}.
              </p>
              <button
                type="button"
                onClick={() => {
                  addPairs(suggestions.map((key) => ({ key, value: '' })));
                  onSuggestionsUsed();
                }}
                className="rounded-md border border-zinc-200 px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                Add them
              </button>
            </div>
          ) : null}

          <div className="space-y-2">
            {rows.map((row, index) => (
              <div key={row.id} className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <input
                    type="text"
                    value={row.key}
                    onChange={(event) =>
                      setRow(row.id, { key: event.target.value.toUpperCase() })
                    }
                    onPaste={(event) => {
                      const text = event.clipboardData.getData('text');
                      if (text.includes('\n') || text.includes('=')) {
                        const pairs = parseEnvText(text);
                        if (pairs.length) {
                          event.preventDefault();
                          const blank = rows.find(
                            (candidate) =>
                              !candidate.key &&
                              !candidate.value &&
                              candidate.id !== row.id,
                          );
                          addPairs(pairs, blank ?? row);
                        }
                      }
                    }}
                    placeholder="EXAMPLE_NAME"
                    aria-label="Key"
                    aria-invalid={!!issues[index]}
                    autoComplete="off"
                    className={`${FIELD} font-mono`}
                  />
                  <span className="mt-0.5 block min-h-3 text-[11px] text-rose-600 dark:text-rose-400">
                    {issues[index]}
                  </span>
                </div>
                <div className="min-w-0 flex-1">
                  <input
                    type={row.show || !row.sens ? 'text' : 'password'}
                    value={row.value}
                    onChange={(event) =>
                      setRow(row.id, { value: event.target.value })
                    }
                    placeholder="value"
                    aria-label="Value"
                    autoComplete="off"
                    className={`${FIELD} font-mono`}
                  />
                </div>
                <button
                  type="button"
                  className="px-1.5 py-1 text-[11px] text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100"
                  aria-label={row.show ? 'Hide value' : 'Show value'}
                  onClick={() => setRow(row.id, { show: !row.show })}
                >
                  {row.show ? 'Hide' : 'Show'}
                </button>
                <button
                  type="button"
                  className="p-1 text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100"
                  aria-label="Remove variable"
                  onClick={() =>
                    onEnvRows(
                      rows.length > 1
                        ? rows.filter((entry) => entry.id !== row.id)
                        : [newEnvRow()],
                    )
                  }
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>

          <div className="flex items-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => onEnvRows([...rows, newEnvRow()])}
              className="inline-flex items-center gap-1 rounded-md border border-zinc-200 px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-900"
            >
              + Add more
            </button>
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-zinc-200 px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 dark:border-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-900">
              <FileUp className="h-3 w-3 text-zinc-400" aria-hidden />
              Import .env
              <input
                type="file"
                accept=".env,.env.*,env,.txt"
                hidden
                onChange={async (event) => {
                  const file = event.target.files?.[0];
                  if (!file) return;
                  // Swap the empty starter row for the imported pairs, so an
                  // empty row does not linger as the first entry.
                  const blank = rows.find(
                    (candidate) => !candidate.key && !candidate.value,
                  );
                  addPairs(parseEnvText(await file.text()), blank);
                  event.target.value = '';
                }}
              />
            </label>
            <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
              or paste the .env contents into a key field
            </span>
          </div>
        </>
      ) : null}
    </div>
  );
}
