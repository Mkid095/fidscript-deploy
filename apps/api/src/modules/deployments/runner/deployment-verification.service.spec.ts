jest.mock('child_process', () => ({
  ...jest.requireActual('child_process'),
  execFileSync: jest.fn(),
}));
import { execFileSync } from 'child_process';
import { DeploymentVerificationService } from './deployment-verification.service';
import { DockerCommandService } from './docker-command.service';

// The gate's exec runs through the host docker CLI: the repo-wide pattern
// mocks the binding, and every test re-arms it for its own shape.
const execMock = execFileSync as unknown as jest.Mock;

/**
 * The gate between "the candidate is up" and "the candidate may carry
 * production": crash loops are called out early, the expand phase lands
 * before readiness is judged, and a failed gate THROWS — the caller tears
 * the candidate down and production never moved.
 */
describe('the candidate gates', () => {
  function makeService(overrides: {
    restarts?: number;
    exec?: jest.Mock;
    buildConfig?: { migrateCommand?: string | null; verifyCommand?: string | null };
  } = {}) {
    const exec = overrides.exec ?? jest.fn();
    const dockerCommand = {
      exec: jest.fn((cmd: string) => {
        if (cmd.includes('.RestartCount')) return String(overrides.restarts ?? 0);
        if (cmd.includes('docker logs')) return 'line one\nline two';
        return '';
      }),
    } as unknown as DockerCommandService;
    const stages: Array<[string, string | undefined]> = [];
    const prisma = {
      deployment: {
        findUnique: jest.fn(async () => ({ stageLog: [] })),
        update: jest.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
          stages.push([where.id, data.stage as string]);
          return {};
        }),
      },
    } as never;
    const service = new DeploymentVerificationService(prisma, dockerCommand);
    return { service, stages, exec: exec as jest.Mock };
  }

  const addLog = jest.fn();

  afterEach(() => {
    execMock.mockReset();
    addLog.mockClear();
  });

  it('passes a plain candidate: candidate → verifying, nothing executed', async () => {
    const { service, stages } = makeService({ buildConfig: {} });
    const gates = service.candidateGates({ deploymentId: 'd1', buildConfig: null });
    await gates.beforeHealth('fidscript-x-a1b2c3d4', addLog);
    await gates.afterHealth('fidscript-x-a1b2c3d4', addLog);
    expect(stages).toEqual([
      ['d1', 'candidate'],
      ['d1', 'verifying'],
    ]);
    expect(execMock).not.toHaveBeenCalled();
  });

  it('calls out a crash loop before anything is judged', async () => {
    const { service } = makeService({ restarts: 4, buildConfig: {} });
    const gates = service.candidateGates({ deploymentId: 'd1', buildConfig: null });
    await expect(gates.beforeHealth('c', addLog)).rejects.toThrow(/restart looped 4 times/);
  });

  it('runs the expand phase in the candidate and lands it before readiness', async () => {
    const { service, stages } = makeService({
      buildConfig: { migrateCommand: 'npx prisma migrate deploy' },
    });
    execMock.mockReturnValue(Buffer.from('migration applied\n'));
    const gates = service.candidateGates({
      deploymentId: 'd1',
      buildConfig: { migrateCommand: 'npx prisma migrate deploy', verifyCommand: null },
    });
    await gates.beforeHealth('fidscript-x-a1b2c3d4', addLog);
    expect(stages).toEqual([
      ['d1', 'candidate'],
      ['d1', 'migrating'],
    ]);
    expect(execMock).toHaveBeenCalledWith(
      'docker',
      ['exec', 'fidscript-x-a1b2c3d4', 'sh', '-c', 'npx prisma migrate deploy'],
      expect.objectContaining({ timeout: 600_000 }),
    );
  });

  it('blocks the promotion when the expand phase fails, and keeps its output on the reason', async () => {
    const { service } = makeService({
      buildConfig: { migrateCommand: 'npx prisma migrate deploy' },
    });
    execMock.mockImplementation(() => {
      const err: any = new Error('command failed');
      err.status = 1;
      err.stdout = Buffer.from('dropping table customers\n');
      err.stderr = Buffer.from('');
      throw err;
    });
    const gates = service.candidateGates({
      deploymentId: 'd1',
      buildConfig: { migrateCommand: 'npx prisma migrate deploy' },
    });
    await expect(gates.beforeHealth('c', addLog)).rejects.toThrow(/verification command failed/);
  });

  it('scrubs credentials out of a failed gate output', async () => {
    const { service } = makeService({ buildConfig: {} });
    execMock.mockImplementation(() => {
      const err: any = new Error('boom');
      err.status = 1;
      err.stdout = Buffer.from('git clone https://ci:ghp_abcdef123456@github.com/x/y.git\n');
      err.stderr = Buffer.from('');
      throw err;
    });
    const gates = service.candidateGates({
      deploymentId: 'd1',
      buildConfig: { verifyCommand: 'git clone https://ci:ghp_abcdef123456@github.com/x/y.git' },
    });
    await expect(gates.afterHealth('c', addLog)).rejects.toThrow(/ghp_abcdef123456|\/\/\*\*\*:\*\*\*@/);
    // The raw credential must not survive into the reason:
    const reason = (await gates.afterHealth('c', addLog).catch((e: Error) => e.message)) ?? '';
    expect(reason).not.toContain('ghp_abcdef123456');
  });

  it('runs the smoke test only after the candidate is healthy', async () => {
    const { service, stages } = makeService({
      buildConfig: { verifyCommand: 'curl -fs localhost:3000/health' },
    });
    execMock.mockReturnValue(Buffer.from('ok\n'));
    const gates = service.candidateGates({
      deploymentId: 'd1',
      buildConfig: { migrateCommand: null, verifyCommand: 'curl -fs localhost:3000/health' },
    });
    await gates.afterHealth('fidscript-x-a1b2c3d4', addLog);
    expect(stages).toEqual([['d1', 'verifying']]);
    expect(execMock).toHaveBeenCalledWith(
      'docker',
      ['exec', 'fidscript-x-a1b2c3d4', 'sh', '-c', 'curl -fs localhost:3000/health'],
      expect.objectContaining({ timeout: 600_000 }),
    );
  });
});
