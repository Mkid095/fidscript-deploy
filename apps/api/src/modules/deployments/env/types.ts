/**
 * The environment layer's shared vocabulary.
 *
 * One engine — discover → classify → validate → report — is shared by the
 * advisory pre-flight endpoint, the runner gate, and the persistence the
 * console reads. Everything in here carries **names, never values**: a
 * requirement says which variable and where it was found; a report says
 * what is missing or conflicting. Values travel only inside the validator's
 * own snapshot, and only so far as conflict detection can compare them —
 * nothing value-shaped ever reaches a report, a log line, or a database
 * row.
 */

/** What a missing required variable may do to a deployment. */
export type EnvGateMode = 'fail' | 'warn' | 'off';

/** The stage at which a variable must be present. */
export type EnvStage = 'build' | 'runtime' | 'both';

/** Who may read a variable's value. */
export type EnvVisibility = 'public' | 'private' | 'internal';

/** How a requirement was classified. */
export type EnvClassification = 'required' | 'optional' | 'conditional';

/** The environment the check was run for. */
export type EnvEnvironment = 'production' | 'preview' | 'development';

/**
 * One variable a deployment wants, and what is known about it.
 *
 * `required` is the enforcement flag; `classification` is the bucket that
 * got it there — an explicitly marked variable is 'required', an example
 * that leaves one empty is 'conditional' (probably wanted, never assumed),
 * and a Dockerfile hint or a valued example is 'optional'.
 */
export interface EnvRequirement {
  key: string;
  /** Where the requirement was found — a file or 'manifest', never a value. */
  source: string;
  classification: EnvClassification;
  required: boolean;
  stage: EnvStage;
  visibility: EnvVisibility;
  /** The framework the adapter that classified this is named for. */
  framework?: string;
  /** A known non-secret default. Stripped from stored reports. */
  default?: string;
  /** A short note an operator can read. */
  note?: string;
}

/** The source label a manifest-derived requirement carries. */
export const MANIFEST_SOURCE = 'manifest';

export type EnvErrorCode =
  /** A compose env_file name is referenced but not in the scanned roots. */
  | 'ENV_FILE_NOT_FOUND'
  /** A required variable is unset, and no stage is involved. */
  | 'ENV_REQUIRED_MISSING'
  /** A build-stage required variable is unset. */
  | 'ENV_BUILD_MISSING'
  /** A runtime-stage required variable is unset. */
  | 'ENV_RUNTIME_MISSING'
  /** One key is set at more than one scope with differing values. */
  | 'ENV_SCOPE_MISMATCH'
  /** A value was present but failed a check (e.g. empty where content is required). */
  | 'ENV_INVALID_VALUE'
  /** An optional / conditional variable is unset — informational. */
  | 'ENV_OPTIONAL_MISSING'
  /** No requirement source was found at all. */
  | 'ENV_HINT';

export interface EnvError {
  code: EnvErrorCode;
  key?: string;
  message: string;
}

export interface EnvWarning {
  code: EnvErrorCode;
  key?: string;
  message: string;
}

/**
 * The result of one environment check.
 *
 * It is what the pre-flight endpoint returns, what the runner gate stores on
 * the release, and what the console renders — a failed gate writes this,
 * with a failed build log entry, and stops: no image is built and no
 * container is started, so a healthy deployment is never replaced by one
 * that was not allowed to start.
 */
export interface EnvValidationResult {
  /** True when no error stands in the way (warnings do not block). */
  ok: boolean;
  framework?: string;
  /** The build target the check was run for, or 'root'. */
  service: string;
  gate: EnvGateMode;
  requirements: EnvRequirement[];
  errors: EnvError[];
  warnings: EnvWarning[];
  /** When the check ran. */
  checkedAt: string;
  environment: EnvEnvironment;
  /** The release's source SHA, when the source is git — the report's freshness anchor. */
  commitSha?: string;
  /** The BuildConfig id + updatedAt the check ran against. */
  configRevision?: string;
  /** The names of the variables present in the merged environment. Names only. */
  setKeys: string[];
}

/**
 * A report as it is stored or sent — the value-shaped fields stripped.
 *
 * `default` is the only place a value survives discovery, and it is a hint
 * (a Dockerfile's `ARG PORT=3000`), not something an operator set: it is
 * removed here, so a stored report and an API response carry only names
 * and metadata.
 */
export function redactReport(result: EnvValidationResult): EnvValidationResult {
  return {
    ...result,
    requirements: result.requirements.map(({ default: _d, ...rest }) => rest),
  };
}

/**
 * The report's own words, as log lines.
 *
 * The runner gate writes these into the build log when a check fails, and
 * the same summary travels to the release row, so a person reading the
 * log of a failed deployment sees the reason — the missing names, where
 * each was required, and where to set them — without scrolling the build.
 */
export function envReportLines(result: EnvValidationResult): string[] {
  const lines: string[] = [];
  if (result.ok && result.warnings.length === 0) {
    lines.push('[env] Environment check passed');
    return lines;
  }
  if (!result.ok) {
    lines.push(
      `[env] Environment check failed — ${result.errors.length} required variable(s) missing:`,
    );
    for (const error of result.errors) {
      lines.push(
        `  [env]   ${error.key ? error.key + ': ' : ''}${error.message}`,
      );
    }
  }
  for (const warning of result.warnings) {
    lines.push(
      `  [env] ${warning.code === 'ENV_SCOPE_MISMATCH' ? 'warning' : 'note'} — ${warning.key ? warning.key + ': ' : ''}${warning.message}`,
    );
  }
  if (!result.ok) {
    lines.push('[env] Set the missing variables in the project environment settings, then deploy again.');
  }
  return lines;
}

/**
 * The one-line reason a history row carries: short, names only.
 *
 * "Environment not ready: 2 required variable(s) missing (DATABASE_URL, JWT_SECRET)"
 */
export function envFailureSummary(result: EnvValidationResult): string {
  if (result.ok) return 'Environment check passed';
  const keys = result.errors
    .map((error) => error.key)
    .filter((key): key is string => Boolean(key));
  const names = keys.length
    ? ` (${keys.slice(0, 4).join(', ')}${keys.length > 4 ? ', …' : ''})`
    : '';
  return `Environment not ready: ${result.errors.length} required variable(s) missing${names}`;
}
