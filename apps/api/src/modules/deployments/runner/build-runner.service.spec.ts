import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The runner reads the release row for its version and writes the registry
// push outcome onto it. Neither touches a real database: the release is a
// fixed stub, the write is captured.
const mockReleaseUpdate = jest.fn(async () => ({ id: 'release-1' }));
jest.mock('../../../prisma/prisma.service', () => ({
  PrismaService: jest
    .fn()
    .mockImplementation(
      () => ({
        release: {
          findUnique: jest.fn(async () => ({ id: 'release-1', version: 'v1' })),
          update: mockReleaseUpdate,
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

function makeRunner(
  ws: string,
  provider: BuildProvider,
  deployed: jest.Mock,
  publish?: jest.Mock,
) {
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
    {
      publish:
        publish ??
        jest.fn(async () => ({ status: 'skipped', reason: 'No registry — local-only.' })),
    } as never,
    { apply: jest.fn(async () => ({ merged: [] })), markMerged: jest.fn() } as never,
    new EnvDiscoveryService(),
    new EnvValidationService(),
    // BuildGovernorService (7th ctor arg): no-op caps so the spec never
    // shells out to `docker update` for the build lane.
    { activate: jest.fn(async () => undefined), deactivate: jest.fn(async () => undefined) } as never,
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
    mockReleaseUpdate.mockClear();
    mockReleaseUpdate.mockImplementation(async () => ({ id: 'release-1' }));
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

describe('the runner registry push', () => {
  let ws: string;
  beforeEach(() => {
    ws = fixtureTree();
    mockReleaseUpdate.mockClear();
    mockReleaseUpdate.mockImplementation(async () => ({ id: 'release-1' }));
  });
  afterEach(() => {
    rmSync(ws, { recursive: true, force: true });
  });

  function builtProvider(): BuildProvider {
    return {
      name: 'test',
      validate: jest.fn(async () => undefined),
      build: jest.fn(
        async () => ({
          imageTag: 'fidscript/soostori:v1',
          buildDurationMs: 0,
          buildLogs: '',
          success: true,
          port: 3000,
        }),
      ),
    };
  }

  it('deploys when the push was skipped — a platform without a registry, as designed', async () => {
    const deployed = jest.fn(async () => ({ containerId: 'c1', deploymentUrl: 'https://x', deployDurationMs: 0, success: true }));
    const publish = jest.fn(async () => ({ status: 'skipped' as const, reason: 'No registry — local-only.' }));
    const runner = makeRunner(ws, builtProvider(), deployed, publish);

    const { buildResult, deployResult } = await runner.buildAndDeploy(
      builtProvider(),
      baseOpts({ envGate: 'off' }) as never,
    );
    void buildResult;

    expect(deployed).toHaveBeenCalled();
    expect(deployResult.success).toBe(true);
    expect(mockReleaseUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          registryPushStatus: 'skipped',
          registryPushTag: null,
        }),
      }),
    );
  });

  it('deploys when the push succeeded, and records the tag', async () => {
    const deployed = jest.fn(async () => ({ containerId: 'c1', deploymentUrl: 'https://x', deployDurationMs: 0, success: true }));
    const publish = jest.fn(async () => ({
      status: 'pushed' as const,
      tag: '172.24.0.11:5000/fidscript/soostori:v1',
    }));
    const runner = makeRunner(ws, builtProvider(), deployed, publish);

    const { deployResult } = await runner.buildAndDeploy(
      builtProvider(),
      baseOpts({ envGate: 'off' }) as never,
    );

    expect(deployed).toHaveBeenCalled();
    expect(deployResult.success).toBe(true);
    expect(mockReleaseUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          registryPushStatus: 'pushed',
          registryPushTag: '172.24.0.11:5000/fidscript/soostori:v1',
        }),
      }),
    );
  });

  it('fails the deployment loudly when a reachable registry is not reached', async () => {
    const deployed = jest.fn(async () => ({ containerId: 'c1', deploymentUrl: 'https://x', deployDurationMs: 0, success: true }));
    const publish = jest.fn(async () => ({
      status: 'failed' as const,
      reason: 'The registry is reachable but no credential is configured for it — check the app-runtime add-on secret.',
    }));
    const runner = makeRunner(ws, builtProvider(), deployed, publish);

    const { buildResult, deployResult } = await runner.buildAndDeploy(
      builtProvider(),
      baseOpts({ envGate: 'off' }) as never,
    );

    // The image was not stored; the container must not be started.
    expect(deployed).not.toHaveBeenCalled();
    expect(buildResult.success).toBe(false);
    expect(buildResult.error).toContain('could not be pushed to the registry');
    expect(deployResult.success).toBe(false);
    // The outcome landed on the release row, in the platform's own words.
    expect(mockReleaseUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          registryPushStatus: 'failed',
          registryPushReason: expect.stringContaining('credential'),
        }),
      }),
    );
  });
});

describe('the in-build cancel boundary', () => {
  let ws: string;
  beforeEach(() => {
    ws = fixtureTree();
  });
  afterEach(() => {
    rmSync(ws, { recursive: true, force: true });
  });

  function builtProvider(): BuildProvider {
    return {
      name: 'test',
      validate: jest.fn(async () => undefined),
      build: jest.fn(
        async () => ({
          imageTag: 'fidscript/soostori:v1',
          buildDurationMs: 0,
          buildLogs: '',
          success: true,
          port: 3000,
        }),
      ),
    };
  }

  it('stops at the first boundary when the cancel is already set: nothing builds, nothing deploys', async () => {
    const deployed = jest.fn(async () => ({ containerId: 'c1', deploymentUrl: 'https://x', deployDurationMs: 0, success: true }));
    const provider = builtProvider();
    const runner = makeRunner(ws, provider, deployed);

    const { buildResult, deployResult } = await runner.buildAndDeploy(
      provider,
      baseOpts({
        envGate: 'off',
        // The operator already asked; the checker says stop at the next
        // boundary, which is this one.
        cancelCheck: jest.fn(async () => 'cancelled' as const),
      }) as never,
    );

    // The pipeline never reached the build: no image, no container, the
    // sentinel error is what the state service settles as a cancellation.
    expect((provider.build as jest.Mock)).not.toHaveBeenCalled();
    expect(deployed).not.toHaveBeenCalled();
    expect(buildResult.success).toBe(false);
    expect(buildResult.error).toBe('CANCELLED_AT_BOUNDARY');
    expect(deployResult.success).toBe(false);
    expect(deployResult.error).toBe('CANCELLED_AT_BOUNDARY');
  });

  it('passes a boundary that is NOT cancelled, and stops at the one that is', async () => {
    const deployed = jest.fn(async () => ({ containerId: 'c1', deploymentUrl: 'https://x', deployDurationMs: 0, success: true }));
    const provider = builtProvider();
    const runner = makeRunner(ws, provider, deployed);
    // The first boundary clears (the request had not landed yet); the
    // second, at the container start, has it.
    const cancelCheck = jest
      .fn(async (): Promise<'cancelled' | null> => null)
      .mockResolvedValueOnce(null) // early boundary: not yet
      .mockResolvedValueOnce('cancelled'); // late boundary: yes

    const { buildResult, deployResult } = await runner.buildAndDeploy(
      provider,
      baseOpts({ envGate: 'off', cancelCheck }) as never,
    );

    // The build RAN — it cleared the first boundary — but the container
    // never started: the stop cost the fetch and the build, not the rest.
    expect((provider.build as jest.Mock)).toHaveBeenCalled();
    expect(deployed).not.toHaveBeenCalled();
    expect(buildResult.error).toBe('CANCELLED_AT_BOUNDARY');
    expect(deployResult.error).toBe('CANCELLED_AT_BOUNDARY');
    expect(cancelCheck).toHaveBeenCalledTimes(2);
  });

  it('runs the whole pipeline when no cancel is ever requested', async () => {
    const deployed = jest.fn(async () => ({ containerId: 'c1', deploymentUrl: 'https://x', deployDurationMs: 0, success: true }));
    const provider = builtProvider();
    const runner = makeRunner(ws, provider, deployed);

    const { deployResult } = await runner.buildAndDeploy(
      provider,
      baseOpts({
        envGate: 'off',
        cancelCheck: jest.fn(async () => null),
      }) as never,
    );

    expect(deployed).toHaveBeenCalled();
    expect(deployResult.success).toBe(true);
  });
});
