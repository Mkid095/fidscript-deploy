import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execSync } from 'node:child_process';
import { DeploymentEnvCheckService } from './deployment-env-check.service';
import { EnvDiscoveryService } from '../env/discovery.service';
import { EnvValidationService } from '../env/validation.service';
import { BadRequestException } from '@nestjs/common';

/**
 * The pre-flight check: the gate's own answer, read before a build.
 *
 * The source is a fixture tree the workspace "clones" into; the variables
 * are the project's rows plus the draft values the wizard is holding.
 */

function makeService({
  envVars = [] as { key: string; value: string }[],
  buildConfig = null,
  releases = [] as unknown[],
  sourceRepo = 'https://github.com/example/app.git',
  withSource = true,
}: {
  envVars?: { key: string; value: string }[];
  buildConfig?: unknown | null;
  releases?: unknown[];
  sourceRepo?: string | null;
  withSource?: boolean;
}): {
  service: DeploymentEnvCheckService;
  ws: string;
} {
  const ws = mkdtempSync(join(tmpdir(), 'fidscript-envcheck-'));
  writeFileSync(
    join(ws, '.env.example'),
    ['# @required', 'DATABASE_URL=', 'LOG_LEVEL=info'].join('\n'),
  );
  // The check's freshness anchor is the tree's HEAD — the fixture tree
  // stands in for the clone, so it gets one the same way a clone would.
  try {
    execSync(
      'git init -q && git config user.email t@example.com && git config user.name t && git add -A && git commit -qm fixture',
      { cwd: ws, stdio: 'ignore' },
    );
  } catch {
    /* the anchor is best-effort; the check works without it */
  }

  const prisma = {
    project: {
      findUnique: jest.fn(async () =>
        withSource
          ? {
              id: 'project-1',
              ownerId: 'owner-1',
              sourceRepo: sourceRepo ?? null,
              sourceBranch: 'main',
              deletedAt: null,
            }
          : {
              id: 'project-1',
              ownerId: 'owner-1',
              sourceRepo: null,
              sourceBranch: 'main',
              deletedAt: null,
            },
      ),
    },
    buildConfig: { findUnique: jest.fn(async () => buildConfig) },
    projectEnv: { findMany: jest.fn(async () => envVars) },
    release: { findFirst: jest.fn(async () => releases[0] ?? null) },
  };
  const workspace = {
    prepareWorkspace: () => ws,
    fetchGitSource: jest.fn(async () => undefined),
    fetchArchiveSource: jest.fn(async () => undefined),
    cleanupWorkspace: jest.fn(),
  };

  const service = new DeploymentEnvCheckService(
    prisma as never,
    { decrypt: (v: string) => v } as never,
    { environmentFor: jest.fn(async () => null) } as never,
    { getCloneCredentials: jest.fn(async () => null) } as never,
    workspace as never,
    // The real engine, the stubbed surroundings: the check under test is
    // the service's merge and redaction, not discovery's.
    new EnvDiscoveryService(),
    new EnvValidationService(),
  );

  return { service, ws };
}

describe('the pre-flight environment check', () => {
  let ws: string;
  afterEach(() => {
    rmSync(ws, { recursive: true, force: true });
  });

  it('fails the check when a required variable is not set, and names it', async () => {
    const fixture = makeService({
      buildConfig: {
        id: 'bc-1',
        updatedAt: new Date('2026-11-28T00:00:00Z'),
        envGate: 'fail',
        envRequirements: null,
        requiredEnvVars: ['DATABASE_URL'],
      },
    });
    ws = fixture.ws;
    const { report, missing } = await fixture.service.check('project-1');
    expect(report.ok).toBe(false);
    expect(missing).toEqual(['DATABASE_URL']);
    // LOG_LEVEL carries a value in the example: a note, not a miss.
    expect(missing).not.toContain('LOG_LEVEL');
  });

  it('passes when the required variable is set in the project environment', async () => {
    const fixture = makeService({
      envVars: [{ key: 'DATABASE_URL', value: 'postgres://project' }],
      buildConfig: {
        id: 'bc-1',
        updatedAt: new Date('2026-11-28T00:00:00Z'),
        envGate: 'fail',
        envRequirements: null,
        requiredEnvVars: ['DATABASE_URL'],
      },
    });
    ws = fixture.ws;
    const { report, missing } = await fixture.service.check('project-1');
    expect(report.ok).toBe(true);
    expect(missing).toEqual([]);
    // And the value the project set never comes back out.
    expect(JSON.stringify(report)).not.toContain('postgres://project');
  });

  it('counts the draft values the wizard is holding as available', async () => {
    const fixture = makeService({
      buildConfig: {
        id: 'bc-1',
        updatedAt: new Date('2026-11-28T00:00:00Z'),
        envGate: 'fail',
        envRequirements: null,
        requiredEnvVars: ['DATABASE_URL'],
      },
    });
    ws = fixture.ws;
    const { report, missing } = await fixture.service.check('project-1', {
      DATABASE_URL: 'postgres://draft',
    });
    expect(report.ok).toBe(true);
    expect(missing).toEqual([]);
    expect(JSON.stringify(report)).not.toContain('postgres://draft');
  });

  it('reports a conflict by name only when two scopes differ', async () => {
    const fixture = makeService({
      envVars: [{ key: 'LOG_LEVEL', value: 'info' }],
    });
    ws = fixture.ws;
    const { report } = await fixture.service.check('project-1', {
      LOG_LEVEL: 'debug',
    });
    const conflict = report.warnings.find((w) => w.code === 'ENV_SCOPE_MISMATCH');
    expect(conflict?.key).toBe('LOG_LEVEL');
    expect(JSON.stringify(report)).not.toContain('info');
    expect(JSON.stringify(report)).not.toContain('debug');
  });

  it('carries its freshness anchors, when the source has a commit', async () => {
    const fixture = makeService({
      releases: [{ sourceUrl: 'https://github.com/example/app.git', branch: 'main' }],
      buildConfig: {
        id: 'bc-1',
        updatedAt: new Date('2026-11-28T00:00:00Z'),
        envGate: 'fail',
        envRequirements: null,
        requiredEnvVars: [],
      },
    });
    ws = fixture.ws;
    const { report } = await fixture.service.check('project-1');
    expect(report.commitSha).toBeDefined();
    expect(report.configRevision).toBe('bc-1:2026-11-28T00:00:00.000Z');
  });

  it('says so, cleanly, when the project has no source yet', async () => {
    const fixture = makeService({ withSource: false });
    ws = fixture.ws;
    await expect(fixture.service.check('project-1')).rejects.toThrow(BadRequestException);
  });
});
