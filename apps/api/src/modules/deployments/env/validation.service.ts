import { Injectable } from '@nestjs/common';
import {
  EnvEnvironment,
  EnvError,
  EnvGateMode,
  EnvRequirement,
  EnvValidationResult,
  EnvWarning,
  MANIFEST_SOURCE,
} from './types';

/**
 * The check itself: what the deployment has, against what it needs.
 *
 * The snapshot is the whole of it — the discovered requirements, the
 * available variables in precedence order, and the freshness anchors.
 * The service is pure over that snapshot, so the runner gate validates
 * the *same* configuration it builds with: one read, one check, one
 * build. Nothing here queries the database or the filesystem, and
 * nothing here knows which gate is authoritative — the caller says.
 */

/** One available variable, in the precedence-ordered snapshot. */
export interface AvailableVar {
  key: string;
  /**
   * Present only so conflict detection can compare; the comparison is the
   * last this value ever does — no report, log, or row carries it.
   */
  value?: string;
  /** The scope that set it: 'project' | 'environment' | 'service' | 'deployment'. */
  source?: string;
}

export interface ValidationSnapshot {
  requirements: EnvRequirement[];
  /** Low precedence first: project < environment < service < deployment. */
  available: AvailableVar[];
  gate: EnvGateMode;
  environment: EnvEnvironment;
  framework?: string;
  /** The build target, or 'root'. */
  service: string;
  commitSha?: string;
  configRevision?: string;
  /** Compose env_file names discovery could not find. */
  missingEnvFiles?: string[];
}

@Injectable()
export class EnvValidationService {
  validate(snapshot: ValidationSnapshot): EnvValidationResult {
    const {
      requirements,
      available,
      gate,
      environment,
      framework,
      service,
      commitSha,
      configRevision,
      missingEnvFiles,
    } = snapshot;

    // 'off' disables the auto-discovered enforcement — the operator's own
    // manifest still binds. A gate is a dial on discovery, not a switch
    // on the requirements the operator wrote.
    const active =
      gate === 'off'
        ? requirements.filter((req) => req.source === MANIFEST_SOURCE)
        : requirements;

    const setKeys: string[] = [];
    const seen = new Set<string>();
    const byKey = new Map<string, Map<string | undefined, string | undefined>>();
    for (const entry of available) {
      if (!seen.has(entry.key)) {
        seen.add(entry.key);
        setKeys.push(entry.key);
      }
      let sources = byKey.get(entry.key);
      if (!sources) {
        sources = new Map();
        byKey.set(entry.key, sources);
      }
      // The highest-precedence source for a key is the last in the list;
      // keep the first-defined value per scope, the scopes are few.
      if (entry.value !== undefined && !sources.has(entry.source)) {
        sources.set(entry.source, entry.value);
      }
    }

    const errors: EnvError[] = [];
    const warnings: EnvWarning[] = [];

    for (const req of active) {
      const isSet = seen.has(req.key);
      if (isSet) continue;

      if (req.classification === 'required') {
        const message = missingMessage(req);
        if (gate === 'warn') {
          warnings.push({
            code: stageCode(req),
            key: req.key,
            message: `${message} — the gate is 'warn', so this deployment proceeds without it`,
          });
        } else {
          errors.push({ code: stageCode(req), key: req.key, message });
        }
      } else {
        // Optional — including conditionals, the "the example left it
        // empty" candidates: they are notes, not failures, in every gate.
        if (req.default !== undefined) continue; // a default stands in
        warnings.push({
          code: 'ENV_OPTIONAL_MISSING',
          key: req.key,
          message: req.note
            ? `${req.note} — set it if the application needs it`
            : 'unset; the application will start without it',
        });
      }
    }

    // Scope conflicts: the same key set at more than one scope with
    // differing values. Detected by comparison, reported by name only —
    // which value won is said, the values themselves are not.
    const conflicts = new Map<string, string[]>();
    for (const [key, sources] of byKey) {
      const values = new Set(sources.values());
      if (sources.size > 1 && values.size > 1) {
        const scopeNames = Array.from(sources.keys()).filter(
          (scope): scope is string => scope !== undefined,
        );
        conflicts.set(key, scopeNames);
      }
    }
    for (const [key, scopes] of Array.from(conflicts.entries()).slice(0, 5)) {
      warnings.push({
        code: 'ENV_SCOPE_MISMATCH',
        key,
        message: `set at ${scopes.join(' and ')} with differing values — the highest-precedence scope wins`,
      });
    }

    // A compose file pulling in a file that is not in the repository.
    for (const file of missingEnvFiles ?? []) {
      warnings.push({
        code: 'ENV_FILE_NOT_FOUND',
        message: `the compose file references ${file}, which is not in the repository — the container will start without it`,
      });
    }

    // Nothing found at all: the repository declares no variables, so
    // there is nothing to check — say so, and let the deployment run.
    if (active.length === 0 && (missingEnvFiles ?? []).length === 0 && gate !== 'off') {
      warnings.push({
        code: 'ENV_HINT',
        message: 'the repository declares no environment variables; add requirements to the build config manifest when the application needs them',
      });
    }

    return {
      ok: errors.length === 0,
      ...(framework ? { framework } : {}),
      service,
      gate,
      requirements: active,
      errors,
      warnings,
      checkedAt: new Date().toISOString(),
      environment,
      ...(commitSha ? { commitSha } : {}),
      ...(configRevision ? { configRevision } : {}),
      setKeys: setKeys.sort(),
    };
  }
}

/** The error code the stage demands. */
function stageCode(req: EnvRequirement): EnvError['code'] {
  if (req.stage === 'build') return 'ENV_BUILD_MISSING';
  if (req.stage === 'runtime') return 'ENV_RUNTIME_MISSING';
  return 'ENV_REQUIRED_MISSING';
}

/** The reason a required variable is missing, worded for the log. */
function missingMessage(req: EnvRequirement): string {
  const where =
    req.stage === 'build'
      ? 'at build time'
      : req.stage === 'runtime'
        ? 'at runtime'
        : 'at build and runtime';
  const note = req.note ? ` — ${req.note}` : '';
  return `required ${where} (${req.source})${note}`;
}
