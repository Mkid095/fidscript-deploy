'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import { Check, CheckCircle2 } from 'lucide-react';

import type { GithubRepo } from '@/lib/api/integrations';
import { DeploymentSourceStep } from '@/components/project/deployment-source-step';
import {
  DeploymentConfigureStep,
  newEnvRow,
  type BuildOverrides,
  type EnvRow,
  type OverrideKey,
} from '@/components/project/deployment-configure-step';
import { DeploymentProgressStep } from '@/components/project/deployment-progress-step';
import {
  createDeploymentAction,
  detectBuildPlanAction,
  updateBuildConfigAction,
  type BuildPlan,
} from '@/app/(project)/projects/[projectId]/deployments/new/actions';

const STEPS = ['Source', 'Detect', 'Configure', 'Deploy'] as const;

/** The checks the platform runs while it reads a repository. */
const DETECT_STEPS = [
  'Connecting to GitHub',
  'Cloning the repository',
  'Reading package.json',
  'Detecting the framework',
  'Looking for .env.example',
];

const noOverrides: BuildOverrides = {
  install: false,
  build: false,
  start: false,
  port: false,
};
const noOverrideValues: Record<OverrideKey, string> = {
  install: '',
  build: '',
  start: '',
  port: '',
};

/**
 * A new deployment.
 *
 * Source, detect, configure, deploy — the four steps the guide names. The
 * repository is read for real, the framework is found by the platform,
 * the variables are set, and then the platform does the work while the
 * page watches it. Every setting the wizard shows is the platform's own.
 */
export function DeploymentWizard({
  projectId,
  projectSlug,
  requiredKeys = [],
  envGate = 'fail',
  domains = [],
  liveDeploymentLabel,
  repos = [],
  githubAccount,
}: {
  projectId: string;
  projectSlug: string;
  /** The variables a deployment may not proceed without (names only). */
  requiredKeys?: string[];
  /** What a missing required variable may do: stop the build, or warn. */
  envGate?: 'fail' | 'warn' | 'off';
  /** The project's own domains — one of them can answer for this deployment. */
  domains?: Array<{
    id: string;
    domain: string;
    dnsStatus: string;
    attached: boolean;
  }>;
  /** What is up right now, if anything. A new deployment replaces it. */
  liveDeploymentLabel?: string | null;
  /** The repositories the connected GitHub account can reach. */
  repos?: GithubRepo[];
  /** The connected GitHub account, when there is one. */
  githubAccount?: { connected: boolean; username: string | null };
}) {
  const [step, setStep] = useState(0);
  const [gitUrl, setGitUrl] = useState('');
  const [branch, setBranch] = useState('main');
  const [plan, setPlan] = useState<BuildPlan | null>(null);
  const [envRows, setEnvRows] = useState<EnvRow[]>([newEnvRow()]);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [subdomain, setSubdomain] = useState('');
  const [buildTarget, setBuildTarget] = useState<string | null>(null);
  const [overrides, setOverrides] = useState<BuildOverrides>(noOverrides);
  const [overrideValues, setOverrideValues] = useState(noOverrideValues);
  const [domainId, setDomainId] = useState<string | null>(null);
  const [deploymentId, setDeploymentId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [, startTransition] = useTransition();
  const [detectStep, setDetectStep] = useState(0);
  const deployRef = useRef<(() => void) | undefined>(undefined);

  // The detection runs for real while the checklist moves: the ticks keep
  // their own time, and the plan's arrival ends the list wherever it is —
  // a fast repository is not made to wait for the theatre.
  useEffect(() => {
    if (step !== 1) return;
    if (detectStep >= DETECT_STEPS.length) return;
    const timer = setTimeout(() => setDetectStep((n) => n + 1), 520);
    return () => clearTimeout(timer);
  }, [step, detectStep]);

  // The detection reads the repository the step names — the one the person
  // pressed, when they pressed it, so a click on a repository goes
  // straight to the reading without a stop at the next button.
  const detect = (url = gitUrl, repoBranch = branch) => {
    setError(null);
    setDetectStep(0);
    setStep(1);
    startTransition(async () => {
      const result = await detectBuildPlanAction(projectId, {
        gitUrl: url,
        branch: repoBranch,
      });
      if (result.error || !result.plan) {
        setError(result.error ?? 'The repository could not be read.');
        setStep(0);
        return;
      }
      setPlan(result.plan);
      setSuggestions(result.plan.envSuggestions ?? []);
      // The detect list finishes its last tick before the configure step
      // opens, so the hand-over reads as one motion, not a cut.
      setDetectStep(DETECT_STEPS.length);
      setTimeout(() => setStep(2), 420);
    });
  };

  const deploy = () => {
    // A new deployment takes over the one that is up. The person has to
    // say so plainly when there is something to replace.
    if (liveDeploymentLabel && !confirmReplace) {
      setConfirmReplace(true);
      return;
    }
    setError(null);
    startTransition(async () => {
      const variables: Record<string, string> = {};
      for (const row of envRows) {
        if (row.key.trim()) variables[row.key.trim()] = row.value;
      }
      // The build's own settings are said before the deployment starts, so
      // the runner reads one config: the monorepo app, and the commands and
      // the port. A switch that is off sends an empty value — an override
      // that was set before is genuinely cleared, not silently kept.
      const configured = await updateBuildConfigAction(projectId, {
        ...(buildTarget ? { buildTarget } : {}),
        installCommand: overrides.install ? overrideValues.install : '',
        buildCommand: overrides.build ? overrideValues.build : '',
        startCommand: overrides.start ? overrideValues.start : '',
        port: overrides.port ? Number(overrideValues.port) || null : null,
      });
      if (configured.error) {
        setError(configured.error);
        return;
      }
      const result = await createDeploymentAction(projectId, {
        gitUrl,
        branch,
        envVars: variables,
        subdomain: domainId ? undefined : subdomain.trim() || undefined,
        domainId: domainId ?? undefined,
      });
      if (result.error || !result.deploymentId) {
        setError(result.error ?? 'The deployment did not start.');
        return;
      }
      setDeploymentId(result.deploymentId);
      setStep(3);
    });
  };

  return (
    <div className="space-y-6 rounded-lg border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-zinc-900/40">
      {/* The stepper */}
      <div className="flex flex-wrap items-center gap-3 border-b border-zinc-200 pb-4 text-xs dark:border-zinc-800/80">
        {STEPS.map((label, index) => {
          const done = index < step;
          const current = index === step;
          return (
            <span key={label} className="inline-flex items-center gap-3">
              <span
                className={`inline-flex items-center gap-2 font-medium transition-colors ${
                  current
                    ? 'text-zinc-900 dark:text-zinc-100'
                    : done
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-zinc-400 dark:text-zinc-500'
                }`}
              >
                <span
                  className={`flex h-5 w-5 items-center justify-center rounded-full text-[11px] font-mono ${
                    current
                      ? 'bg-orange-500 text-white'
                      : done
                        ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                        : 'bg-zinc-100 text-zinc-500 dark:bg-zinc-800'
                  }`}
                >
                  {done ? <Check className="h-3 w-3" /> : index + 1}
                </span>
                <span>{label}</span>
              </span>
              {index < STEPS.length - 1 ? (
                <span className="text-zinc-300 dark:text-zinc-700">·</span>
              ) : null}
            </span>
          );
        })}
      </div>

      {error ? (
        <div className="rounded-md border border-rose-500/30 bg-rose-500/5 px-4 py-3 text-xs text-rose-600 dark:text-rose-400">
          {error}
        </div>
      ) : null}

      {step === 0 ? (
        <DeploymentSourceStep
          gitUrl={gitUrl}
          branch={branch}
          repos={repos}
          githubAccount={githubAccount}
          onChange={(next) => {
            setGitUrl(next.gitUrl);
            setBranch(next.branch);
          }}
          onPick={(pick) => detect(pick.gitUrl, pick.branch)}
          onImport={(url, br) => detect(url, br)}
        />
      ) : null}

      {step === 1 ? (
        <DetectChecklist
          repoLabel={gitUrl}
          current={detectStep}
          failed={!!error}
        />
      ) : null}

      {step === 2 && plan ? (
        <DeploymentConfigureStep
          projectId={projectId}
          plan={plan}
          envRows={envRows}
          onEnvRows={setEnvRows}
          suggestions={suggestions}
          onSuggestionsUsed={() => setSuggestions([])}
          requiredKeys={requiredKeys}
          envGate={envGate}
          subdomain={subdomain}
          onSubdomain={setSubdomain}
          buildTarget={buildTarget}
          onBuildTarget={setBuildTarget}
          domains={domains}
          domainId={domainId}
          onDomainId={setDomainId}
          overrides={overrides}
          onOverrides={setOverrides}
          overrideValues={overrideValues}
          onOverrideValues={setOverrideValues}
          onDeploy={deploy}
          registerDeploy={(fn) => {
            deployRef.current = fn;
          }}
          onBack={() => setStep(0)}
          replaceWarning={
            liveDeploymentLabel ? (
              <div
                className={`rounded-md border px-4 py-3 text-xs ${
                  confirmReplace
                    ? 'border-rose-500/40 bg-rose-500/5 text-rose-600 dark:text-rose-400'
                    : 'border-amber-500/40 bg-amber-500/5 text-zinc-900 dark:text-zinc-100'
                }`}
              >
                {confirmReplace ? (
                  <p>
                    This replaces{' '}
                    <span className="font-medium">{liveDeploymentLabel}</span>{' '}
                    — the live application comes down while the new one
                    builds. Press the button again to take it over.
                  </p>
                ) : (
                  <p>
                    <span className="font-medium">{liveDeploymentLabel}</span>{' '}
                    is up now. This deployment takes its place — one
                    application answers on the project&apos;s name at a time.
                  </p>
                )}
              </div>
            ) : null
          }
        />
      ) : null}

      {step === 3 && deploymentId ? (
        <DeploymentProgressStep
          projectId={projectId}
          projectSlug={projectSlug}
          deploymentId={deploymentId}
          deployLabel={
            confirmReplace ? `replacing ${liveDeploymentLabel}` : undefined
          }
          frameworkLabel={plan?.frameworkLabel}
          onRetry={deploy}
          remainingApps={(plan?.apps ?? []).filter(
            (app) => app.path !== buildTarget,
          )}
          onDeployAnother={(path) => {
            setBuildTarget(path);
            setDeploymentId(null);
            setSubdomain('');
            setOverrides(noOverrides);
            setOverrideValues(noOverrideValues);
            setStep(2);
          }}
        />
      ) : null}
    </div>
  );
}

/**
 * The reading of the repository, as a checklist.
 *
 * The steps are the platform's own work, named; the ticks keep their own
 * time and the real detection ends the list wherever it has got to.
 */
function DetectChecklist({
  repoLabel,
  current,
  failed,
}: {
  repoLabel: string;
  current: number;
  failed: boolean;
}) {
  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          Reading the repository
        </h2>
        <p className="mt-0.5 font-mono text-xs text-zinc-500 dark:text-zinc-400">
          {repoLabel}
        </p>
      </div>

      <div className="space-y-2.5">
        {DETECT_STEPS.map((label, index) => {
          const done = !failed && index < current;
          return (
            <div
              key={label}
              className={`flex items-center gap-3 rounded-md border px-4 py-3 font-mono text-xs transition-colors ${
                done
                  ? 'border-emerald-500/30 bg-emerald-500/5 text-emerald-600 dark:text-emerald-400'
                  : 'border-zinc-200 text-zinc-400 dark:border-zinc-800'
              }`}
            >
              <CheckCircle2
                className={`h-4 w-4 shrink-0 ${
                  done ? 'opacity-100' : 'opacity-25'
                }`}
              />
              <span>{label}</span>
            </div>
          );
        })}
      </div>

      {failed ? (
        <p className="text-xs text-rose-600 dark:text-rose-400">
          The repository could not be read — the error is above. Fix the
          address or the branch and try again.
        </p>
      ) : null}
    </div>
  );
}
