import { DockerSpaceService } from './docker-space.service';

jest.mock('child_process', () => ({
  ...jest.requireActual('child_process'),
  exec: jest.fn(),
}));
import { exec } from 'child_process';

const execMock = exec as unknown as jest.Mock;

/**
 * The reclaim ladder only ever touches what the daemon calls
 * reclaimable — and the measurement that proves it is the machine's own
 * disk, not the daemon's bookkeeping.
 */

function makeService({
  dfBefore,
  dfAfter,
  dfLines,
  spaceLines,
}: {
  dfBefore: string;
  dfAfter: string;
  dfLines?: string;
  spaceLines?: string;
}) {
  // `df` is asked twice by a reclaim: before (used falls) and after.
  const dfOutputs = [dfBefore, dfAfter, ...(dfLines ? [dfLines] : [])];
  let dfCall = 0;
  // The service calls exec with a callback — the mock must answer one.
  execMock.mockImplementation(
    (cmd: string, _opts: unknown, cb: (err: unknown, out: string) => void) => {
      let out = '';
      if (cmd === 'df -B1 -P /') {
        out = dfOutputs[Math.min(dfCall++, dfOutputs.length - 1)] ?? dfAfter;
      }
      if (cmd.includes('docker system df')) {
        out = spaceLines ?? '';
      }
      if (
        cmd.includes('docker system prune') ||
        cmd.includes('docker builder prune') ||
        cmd.includes('docker buildx prune') ||
        cmd.includes('docker image prune') ||
        cmd.includes('docker container prune') ||
        cmd.includes('docker network prune')
      ) {
        out = 'Total reclaimed space: 0B';
      }
      cb(null, out);
    },
  );
  return new DockerSpaceService();
}

/** The shape `docker system df --format '{{json .}}'` really has. */
function spaceLinesJson() {
  return [
    JSON.stringify({ Type: 'Images', Total: 28, Active: 27, Size: '15.09GB', Reclaimable: '1.159GB (7%)' }),
    JSON.stringify({ Type: 'Build Cache', Total: 165, Active: 165, Size: '21.1GB', Reclaimable: '0B' }),
    JSON.stringify({ Type: 'Containers', Total: 31, Active: 31, Size: '7.045MB', Reclaimable: '0B (0%)' }),
    JSON.stringify({ Type: 'Local Volumes', Total: 20, Active: 20, Size: '2.686GB', Reclaimable: '0B (0%)' }),
  ].join('\n');
}

describe('reading the space report', () => {
  it('reads the daemon’s own numbers, reclaimable included', async () => {
    const service = makeService({
      dfBefore: 'Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/sda1 80000000000 80000000000 0 100% /',
      dfAfter: 'Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/sda1 80000000000 80000000000 0 100% /',
      spaceLines: spaceLinesJson(),
    });
    const report = await service.report();
    expect(report.docker.images).toEqual({ total: 15.09e9, reclaimable: 1.159e9 });
    expect(report.docker.buildCache).toEqual({ total: 21.1e9, reclaimable: 0 });
    expect(report.docker.volumes).toEqual({ total: 2.686e9, reclaimable: 0 });
    expect(report.disk.total).toBe(80000000000);
    expect(report.disk.used).toBe(80000000000);
    expect(report.disk.usedPercent).toBeGreaterThanOrEqual(80);
  });

  it('does not crash when the daemon answers nothing', async () => {
    const service = makeService({ dfBefore: '', dfAfter: '', spaceLines: '' });
    const report = await service.report();
    expect(report.docker.images.total).toBe(0);
    expect(report.disk.total).toBe(0);
  });
});

describe('the reclaim ladder', () => {
  it('touches only the safe steps, and measures against the machine’s own disk', async () => {
    const service = makeService({
      // 80GB before, 77GB after → 3GB actually came back to the operator.
      dfBefore: 'Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/sda1 80000000000 80000000000 0 100% /',
      dfAfter: 'Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/sda1 80000000000 77000000000 0 96% /',
      spaceLines: spaceLinesJson(),
    });

    const result = await service.reclaim();

    expect(result.reclaimedBytes).toBe(3e9);
    const commands = execMock.mock.calls.map((c) => String(c[0])).filter((c) => c.includes('docker'));
    expect(commands).toContain('docker system prune -f');
    // The build cache is capped, not swept: keep a few GB of recent layers.
    expect(commands).toContain('docker buildx prune -f --max-used-space 4G');
    // The safety rule, asserted: no step may reach for volumes, tagged
    // images, or an unfiltered container sweep that can catch platform infra.
    for (const cmd of commands) {
      expect(cmd).not.toContain('volumes');
      expect(cmd).not.toContain('image prune -a');
      expect(cmd).not.toContain('--all');
      expect(cmd).not.toContain('rm -f');
      // A bare `container prune` with no name filter is the bug that took
      // NATS/Stalwart/Loki down; it must never appear in a shallow sweep.
      const bareContainerPrune = cmd.includes('docker container prune') && !cmd.includes('name=fidscript');
      expect(bareContainerPrune).toBe(false);
    }
  });

  it('reports zero (not a negative) when nothing was free', async () => {
    const same = 'Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/sda1 80000000000 80000000000 0 100% /';
    const service = makeService({ dfBefore: same, dfAfter: same, spaceLines: spaceLinesJson() });
    expect((await service.reclaim()).reclaimedBytes).toBe(0);
  });
});
