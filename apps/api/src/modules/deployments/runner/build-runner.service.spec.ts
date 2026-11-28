import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The runner reads the release row for its version. The gate's job is to
// decide what happens BEFORE any build, so the test never wants the
// database — the release is a fixed stub.
jest.mock('../../../prisma/prisma.service', () => ({
  PrismaService: jest
    .fn()
    .mockImplementation(
      () => ({
        release: {
          findUnique: jest.fn(async () => ({ id: 'release-1', version: 'v1' })),
        },
      }),
    ),
}));

import { BuildRunnerService } from './build-runner.service';
import { EnvDiscoveryService } from '../env/discovery.service';
import { EnvValidationService } from '../env/validation.service';
import type { BuildProvider } from '../providers/build-provider.interface';

function fixtureTree(): string {
  const ws = mkdtempSync(join(tmpdir(), 'fidscript-runner-'));
  writeFileSync(
    join(ws, '.env.example'),
    ['# @required', 'DATABASE_URL=', 'PORT=3000'].join('\n'),
  );
  return ws;
}

function makeRunner(ws: string, provider: BuildProvider, deployed: jest.Mock) {
  const runner = new BuildRunnerService(
    {
      deployContainer: deployed,
      redeployExistingImage: jest.fn(),
      teardown: jest.fn(),
      restart: jest.fn(),
      stop: jest.fn(),
    } as never,
    {
      prepareWorkspace: () => ws,
      fetchGitSource: jest.fn(async () => undefined),
      fetchArchiveSource: jest.fn(async () => undefined),
      cleanupWorkspace: jest.fn(),
    } as never,
    { publish: jest.fn(async () => false) } as never,
    { apply: jest.fn(async () => ({ merged: [] })), markMerged: jest.fn() } as never,
    new EnvDiscoveryService(),
    new EnvValidationService(),
  );
  return runner;
}

function baseOpts(over: Record<string, unknown> = {}) {
  return {
    deploymentId: 'deployment-1',
    releaseId: 'release-1',
    projectId: 'project-1',
    projectSlug: 'soostori',
    projectType: 'NODE',
    source: { type: 'git' as const, url: 'https://github.com/x/y', branch: 'main' },
    envVars: [] as { key: string; value: string }[],
    startupTimeoutSeconds: 120,
    onLog: () => undefined,
    ...over,
  };
}

describe('the runner environment gate', () => {
  let ws: string;
  beforeEach(() => {
    ws = fixtureTree();
  });
  afterEach(() => {
    rmSync(ws, { recursive: true, force: true });
  });

  it('stops the build when a required variable is missing, building nothing', async () => {
    let built = 0;
    const provider: BuildProvider = {
      name: 'test',
      validate: jest.fn(async () => undefined),
      build: jest.fn(async () => {
        built++;
        return { imageTag: 'fidscript/soostori:v1', buildDurationMs: 0, buildLogs: '', success: true, port: 3000 };
      }),
    };
    const deployed = jest.fn(async () => ({ containerId: 'c1', deploymentUrl: 'https://x', deployDurationMs: 0, success: true }));
    const runner = makeRunner(ws, provider, deployed);

    const { buildResult, deployResult, envValidation } = await runner.buildAndDeploy(
      provider,
      baseOpts({ envGate: 'fail', requiredEnvVars: ['DATABASE_URL'] }) as never,
    );

    expect(buildResult.success).toBe(false);
    expect(built).toBe(0);
    expect(deployed).not.toHaveBeenCalled();
    expect(envValidation?.ok).toBe(false);
    expect(envFailureMessage(buildResult, deployResult)).toMatch(/DATABASE_URL/);
  });

  it('proceeds under the warn gate and records the miss as a warning', async () => {
    let built = 0;
    const provider: BuildProvider = {
      name: 'test',
      validate: jest.fn(async () => undefined),
      build: jest.fn(async () => {
        built++;
        return { imageTag: 'fidscript/soostori:v1', buildDurationMs: 0, buildLogs: '', success: true, port: 3000 };
      }),
    };
    const deployed = jest.fn(async () => ({ containerId: 'c1', deploymentUrl: 'https://x', deployDurationMs: 0, success: true }));
    const runner = makeRunner(ws, provider, deployed);

    const { buildResult, envValidation } = await runner.buildAndDeploy(
      provider,
      baseOpts({ envGate: 'warn', requiredEnvVars: ['DATABASE_URL'] }) as never,
    );

    expect(buildResult.success).toBe(true);
    expect(built).toBe(1);
    // The gate ran, saw the miss, and downgraded it to a warning.
    expect(envValidation?.ok).toBe(true);
    expect(envValidation?.warnings.some((w) => w.key === 'DATABASE_URL')).toBe(true);
  });

  it('ignores a discovered miss under the off gate, but not the operator manifest', async () => {
    let built = 0;
    const provider: BuildProvider = {
      name: 'test',
      validate: jest.fn(async () => undefined),
      build: jest.fn(async () => {
        built++;
        return { imageTag: 'fidscript/soostori:v1', buildDurationMs: 0, buildLogs: '', success: true, port: 3000 };
      }),
      detectFrameworkId: jest.fn(async () => 'node'),
    };
    const deployed = jest.fn(async () => ({ containerId: 'c1', deploymentUrl: 'https://x', deployDurationMs: 0, success: true }));
    const runner = makeRunner(ws, provider, deployed);

    // DATABASE_URL is marked @required in .env.example. Under 'off' with
    // no manifest, that discovery is not enforced: the build proceeds.
    const off = await runner.buildAndDeploy(
      provider,
      baseOpts({ envGate: 'off' }) as never,
    );
    expect(off.buildResult.success).toBe(true);
    expect(built).toBe(1);

    // The same miss, written into the operator's manifest, still binds.
    built = 0;
    const offWithManifest = await runner.buildAndDeploy(
      provider,
      baseOpts({
        envGate: 'off',
        envRequirements: [
          { key: 'DATABASE_URL', required: true, stage: 'runtime', visibility: 'internal', source: 'manifest', classification: 'required' },
        ],
      }) as never,
    );
    expect(offWithManifest.buildResult.success).toBe(false);
    expect(built).toBe(0);
  });

  it('proceeds when the required variable is set', async () => {
    let built = 0;
    const provider: BuildProvider = {
      name: 'test',
      validate: jest.fn(async () => undefined),
      build: jest.fn(async () => {
        built++;
        return { imageTag: 'fidscript/soostori:v1', buildDurationMs: 0, buildLogs: '', success: true, port: 3000 };
      }),
    };
    const deployed = jest.fn(async () => ({ containerId: 'c1', deploymentUrl: 'https://x', deployDurationMs: 0, success: true }));
    const runner = makeRunner(ws, provider, deployed);

    const { buildResult, envValidation } = await runner.buildAndDeploy(
      provider,
      baseOpts({
        envGate: 'fail',
        requiredEnvVars: ['DATABASE_URL'],
        availableVars: [{ key: 'DATABASE_URL', value: 'postgres://s', source: 'project' }],
      }) as never,
    );

    expect(buildResult.success).toBe(true);
    expect(built).toBe(1);
    expect(envValidation?.ok).toBe(true);
    // And the value never reached the report.
    expect(JSON.stringify(envValidation)).not.toContain('postgres://s');
  });

  it('stamps the report with the commit and config revision it ran against', async () => {
    const provider: BuildProvider = {
      name: 'test',
      validate: jest.fn(async () => undefined),
      build: jest.fn(async () => ({ imageTag: 't', buildDurationMs: 0, buildLogs: '', success: true, port: 3000 })),
    };
    const deployed = jest.fn(async () => ({ containerId: 'c1', deploymentUrl: 'https://x', deployDurationMs: 0, success: true }));
    const runner = makeRunner(ws, provider, deployed);

    const { envValidation } = await runner.buildAndDeploy(
      provider,
      baseOpts({
        commitSha: 'abc1234',
        configRevision: 'bc-1:2026-11-28T00:00:00.000Z',
        availableVars: [{ key: 'DATABASE_URL', value: 'x', source: 'project' }],
      }) as never,
    );

    expect(envValidation?.commitSha).toBe('abc1234');
    expect(envValidation?.configRevision).toBe('bc-1:2026-11-28T00:00:00.000Z');
  });
});

function envFailureMessage(
  buildResult: { error?: string },
  deployResult: { error?: string },
): string {
  return `${buildResult.error ?? ''} ${deployResult.error ?? ''}`;
}
