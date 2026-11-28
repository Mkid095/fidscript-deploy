import { EnvValidationService } from './validation.service';
import type { ValidationSnapshot } from './validation.service';
import {
  MANIFEST_SOURCE,
  redactReport,
  envReportLines,
  envFailureSummary,
} from './types';
import type { EnvRequirement } from './types';

/**
 * The check: what is available, against what is needed, under each gate.
 */

const service = new EnvValidationService();

function req(
  key: string,
  over: Partial<EnvRequirement> = {},
): EnvRequirement {
  return {
    key,
    source: '.env.example',
    classification: over.classification ?? 'required',
    required: over.required ?? true,
    stage: over.stage ?? 'both',
    visibility: over.visibility ?? 'internal',
    ...over,
  };
}

function snapshot(
  over: Partial<ValidationSnapshot> = {},
): ValidationSnapshot {
  return {
    requirements: [],
    available: [],
    gate: 'fail',
    environment: 'production',
    service: 'root',
    ...over,
  };
}

describe('env validation', () => {
  it('fails a deployment missing a required variable, naming it and its stage', () => {
    const result = service.validate(
      snapshot({
        requirements: [
          req('DATABASE_URL', { stage: 'runtime' }),
          req('BUILD_ID', { stage: 'build' }),
          req('API_KEY'),
        ],
        available: [],
      }),
    );
    expect(result.ok).toBe(false);
    const codes = new Map(result.errors.map((e) => [e.key, e.code]));
    expect(codes.get('DATABASE_URL')).toBe('ENV_RUNTIME_MISSING');
    expect(codes.get('BUILD_ID')).toBe('ENV_BUILD_MISSING');
    expect(codes.get('API_KEY')).toBe('ENV_REQUIRED_MISSING');
    expect(result.errors.every((e) => e.key)).toBe(true);
  });

  it('passes when everything required is set', () => {
    const result = service.validate(
      snapshot({
        requirements: [req('DATABASE_URL', { stage: 'runtime' })],
        available: [{ key: 'DATABASE_URL', value: 'postgres://x', source: 'project' }],
      }),
    );
    expect(result.ok).toBe(true);
    expect(result.errors).toHaveLength(0);
    expect(result.setKeys).toEqual(['DATABASE_URL']);
    // Names only: the value is not in the report.
    expect(JSON.stringify(result)).not.toContain('postgres://x');
  });

  it('warns on a missing optional variable but does not fail', () => {
    const result = service.validate(
      snapshot({
        requirements: [req('LOG_LEVEL', { required: false, classification: 'optional' })],
        available: [],
      }),
    );
    expect(result.ok).toBe(true);
    expect(result.warnings.some((w) => w.code === 'ENV_OPTIONAL_MISSING' && w.key === 'LOG_LEVEL')).toBe(true);
  });

  it('says nothing for an optional that carries a default', () => {
    const result = service.validate(
      snapshot({
        requirements: [
          req('PORT', {
            required: false,
            classification: 'optional',
            default: '3000',
          }),
        ],
        available: [],
      }),
    );
    expect(result.warnings).toHaveLength(0);
    expect(result.ok).toBe(true);
  });

  it('treats a conditional (empty example) as a note, in every gate', () => {
    const result = service.validate(
      snapshot({
        requirements: [
          req('SECRET_KEY', {
            required: true,
            classification: 'conditional',
            note: 'the example leaves it empty',
          }),
        ],
        available: [],
      }),
    );
    expect(result.ok).toBe(true);
    expect(result.errors).toHaveLength(0);
    expect(result.warnings.some((w) => w.key === 'SECRET_KEY')).toBe(true);
  });

  it('demotes required misses to warnings under the warn gate', () => {
    const result = service.validate(
      snapshot({
        gate: 'warn',
        requirements: [req('DATABASE_URL')],
        available: [],
      }),
    );
    expect(result.ok).toBe(true);
    expect(result.errors).toHaveLength(0);
    expect(result.warnings.some((w) => w.key === 'DATABASE_URL' && w.code === 'ENV_REQUIRED_MISSING')).toBe(true);
  });

  it('lets the off gate stop auto-discovered enforcement while the manifest still binds', () => {
    const result = service.validate(
      snapshot({
        gate: 'off',
        requirements: [
          req('DISCOVERED_VAR'),
          { ...req('MANIFEST_VAR'), source: MANIFEST_SOURCE },
        ],
        available: [],
      }),
    );
    const keys = [
      ...result.errors.map((e) => e.key),
      ...result.warnings.map((w) => w.key),
    ];
    expect(keys).not.toContain('DISCOVERED_VAR');
    expect(keys).toContain('MANIFEST_VAR');
    expect(result.ok).toBe(false);
  });

  it('detects a scope conflict by name only', () => {
    const result = service.validate(
      snapshot({
        requirements: [req('DATABASE_URL')],
        available: [
          { key: 'DATABASE_URL', value: 'postgres://project', source: 'project' },
          { key: 'DATABASE_URL', value: 'postgres://deployment', source: 'deployment' },
        ],
      }),
    );
    const mismatch = result.warnings.find((w) => w.code === 'ENV_SCOPE_MISMATCH');
    expect(mismatch?.key).toBe('DATABASE_URL');
    expect(mismatch?.message).toMatch(/project and deployment/);
    // The differing values are compared, not exposed.
    expect(JSON.stringify(result)).not.toContain('postgres://');
  });

  it('does not flag a scope repeat that carries the same value', () => {
    const result = service.validate(
      snapshot({
        available: [
          { key: 'PORT', value: '3000', source: 'project' },
          { key: 'PORT', value: '3000', source: 'deployment' },
        ],
      }),
    );
    expect(result.warnings.some((w) => w.code === 'ENV_SCOPE_MISMATCH')).toBe(false);
  });

  it('reports a missing compose env_file by name', () => {
    const result = service.validate(
      snapshot({ missingEnvFiles: ['prod.env'] }),
    );
    expect(result.warnings.some((w) => w.code === 'ENV_FILE_NOT_FOUND')).toBe(true);
    expect(result.ok).toBe(true);
  });

  it('says so when nothing is declared, without blocking', () => {
    const result = service.validate(snapshot({}));
    expect(result.ok).toBe(true);
    expect(result.warnings.some((w) => w.code === 'ENV_HINT')).toBe(true);
  });

  it('carries its freshness anchors and redacts its own values', () => {
    const result = service.validate(
      snapshot({
        requirements: [req('APP_VERSION', { required: false, classification: 'optional', default: '20' })],
        commitSha: '0123456789abcdef0123456789abcdef01234567',
        configRevision: 'bc-1:2026-11-28T00:00:00.000Z',
      }),
    );
    expect(result.commitSha).toBe('0123456789abcdef0123456789abcdef01234567');
    expect(result.configRevision).toBe('bc-1:2026-11-28T00:00:00.000Z');
    expect(result.requirements[0].default).toBe('20');
    const stored = redactReport(result);
    expect(JSON.stringify(stored)).not.toContain('"20"');
    expect(stored.requirements[0].key).toBe('APP_VERSION');
  });

  it('writes report lines a person can read, and a summary for the history', () => {
    const result = service.validate(
      snapshot({
        requirements: [req('DATABASE_URL', { stage: 'runtime' }), req('API_KEY')],
        available: [],
      }),
    );
    const lines = envReportLines(result);
    expect(lines[0]).toMatch(/Environment check failed/);
    expect(lines.join('\n')).toContain('DATABASE_URL');
    expect(lines.join('\n')).toContain('API_KEY');
    expect(lines.join('\n')).not.toContain('postgres');

    const summary = envFailureSummary(result);
    expect(summary).toMatch(/Environment not ready: 2 required/);
    expect(summary).toContain('DATABASE_URL');

    const passed = service.validate(
      snapshot({ available: [{ key: 'DATABASE_URL', value: 'x', source: 'project' }] }),
    );
    expect(envFailureSummary(passed)).toBe('Environment check passed');
  });
});
