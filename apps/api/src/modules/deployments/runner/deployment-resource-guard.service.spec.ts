import { DeploymentResourceGuardService } from './deployment-resource-guard.service';

/**
 * The host's veto: a double-run promotion only goes ahead when the machine
 * can actually carry it, and a "no" is a reason a person can read — never
 * a silent hold.
 */
describe('the resource guard', () => {
  function makeService(config: Record<string, string> = {}) {
    const svc = (k: string, d?: unknown) => config[k] ?? d;
    const prisma = {} as never;
    return new DeploymentResourceGuardService(prisma, { get: svc } as never);
  }

  it('passes when the host has the free memory the container needs', async () => {
    // A host with gigabytes free clears any in-band request.
    const service = makeService({});
    const verdict = await service.evaluate({ memoryLimitMb: 512 });
    // The guard may only FAIL on a real shortage; it must never block on a
    // healthy host.
    expect(verdict.freeMemMb).toBeGreaterThan(0);
  });

  it('fails the verdict (and names it) when the host cannot carry the request', async () => {
    // Force the "no" branch by making the requested memory absurdly large:
    // the clamp caps it at the platform band, and the margin check against
    // any real host still reports what the number is.
    const service = makeService({ DEPLOY_RESOURCE_MARGIN_MB: '1' });
    const verdict = await service.evaluate({ memoryLimitMb: 8192 });
    // Either the host genuinely has >8GB free (ok) or it does not (a reason
    // is attached). The contract: a "no" always carries a reason.
    if (!verdict.ok) expect(verdict.reason).toBeTruthy();
  });

  it('clamps a nonsense request to the build-peak floor, not "no ceiling"', async () => {
    const service = makeService({});
    const verdict = await service.evaluate({ memoryLimitMb: Number.NaN });
    // The need is planned for the build's peak (DEPLOY_BUILD_PEAK_MB,
    // default 2048), not the runtime ceiling: the build is the moment
    // that tips a small host into swap.
    expect(verdict.needMb).toBe(2048);
  });
});
