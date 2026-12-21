import { classifyFailure } from './failure-classifier';

/**
 * The failure classifier, as a retry policy reads it: the words that say
 * what happened become the class that says what to DO about it. A resource
 * pressure is "wait and try again"; a broken build is "fix the code"; a
 * router that will not sync is "look at the edge". The class is a keyword
 * read over the already-scrubbed reason, and it errs toward `unknown`
 * rather than inventing a category the words do not name.
 */
describe('classifyFailure', () => {
  it('reads the resource guard holds as resource, first and exactly', () => {
    expect(classifyFailure('Host resource pressure: host headroom 1800 MB below the 2560 MB needed — held')).toBe('resource');
    expect(classifyFailure('host headroom is below the margin')).toBe('resource');
  });

  it('reads the env gate as env_validation even when it names the build', () => {
    expect(classifyFailure('The environment gate failed: missing environment variable DATABASE_URL')).toBe('env_validation');
    expect(classifyFailure('env vars do not satisfy the manifest')).toBe('env_validation');
  });

  it('reads a cutover failure as promotion when the words name the flip, not its mechanism', () => {
    expect(classifyFailure('The cutover would not complete')).toBe('promotion');
    expect(classifyFailure('draining the predecessor stalled')).toBe('promotion');
    expect(classifyFailure('the flip could not be promoted by the operator')).toBe('promotion');
  });

  it('lets the mechanism win over the stage: a cutover that died on health is a health failure', () => {
    // The cutover word is there, but the words that say WHY are the
    // health check's. A retry re-runs the flip; only a fixed container
    // passes it — so the class names the fix, not the stage.
    expect(classifyFailure('The cutover would not complete: the new container did not become healthy')).toBe('health');
  });

  it('reads a routing failure as routing', () => {
    expect(classifyFailure('No router was published for the custom domain — it is unrouted')).toBe('routing');
    expect(classifyFailure('route sync returned no routers')).toBe('routing');
  });

  it('reads a docker-layer failure as docker', () => {
    expect(classifyFailure('docker build failed at the install step')).toBe('docker');
    expect(classifyFailure('image not found: fidscript/app:abc')).toBe('docker');
  });

  it('reads a health failure as health when it is not a cutover', () => {
    // "did not become healthy" inside a cutover sentence is promotion (the
    // cutover word wins, being earlier in the stage markers); a bare health
    // miss is health.
    expect(classifyFailure('the container stopped answering its health check')).toBe('health');
    expect(classifyFailure('readiness timed out')).toBe('health');
  });

  it('reads a worker interruption as worker_interrupted', () => {
    expect(classifyFailure('the build was interrupted: the process restarted mid-build')).toBe('worker_interrupted');
    expect(classifyFailure('recovered from a crash — re-driving the lane holder')).toBe('worker_interrupted');
  });

  it('reads a timed-out build as build, not docker', () => {
    expect(classifyFailure('the build timed out after 15 minutes')).toBe('build');
    expect(classifyFailure('npm install hung and timed out')).toBe('build');
  });

  it('defaults a build that died in the compiler to build', () => {
    expect(classifyFailure('the compiler reported 3 errors in src/main.ts')).toBe('build');
    expect(classifyFailure('pnpm install failed')).toBe('build');
  });

  it('returns unknown when there are no words to classify', () => {
    expect(classifyFailure('')).toBe('unknown');
    expect(classifyFailure(null)).toBe('unknown');
    expect(classifyFailure(undefined)).toBe('unknown');
  });
});
