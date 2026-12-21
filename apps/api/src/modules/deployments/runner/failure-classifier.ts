/**
 * classifyFailure — WHAT KIND of thing just failed.
 *
 * The free-text failureReason says what happened; the class says which
 * machinery broke, and that is what a retry policy (or a person at 3am)
 * needs: "resource exhaustion — wait and retry" is not the same answer as
 * "the build is broken — fix the code, retrying will not help".
 *
 * The classification is a keyword read over the recorded reason, run at
 * the markFailed boundary where the reason is already scrubbed of
 * credentials. It errs toward `unknown` — an unclassified failure is still
 * a recorded one.
 */
export type FailureClass =
  | 'build'
  | 'env_validation'
  | 'resource'
  | 'docker'
  | 'health'
  | 'routing'
  | 'promotion'
  | 'worker_interrupted'
  | 'unknown';

/**
 * The resource-guard's hold/fail reasons are the platform's own words, so
 * they match first and exactly: a pressure that stopped a build before it
 * started is a `resource` failure, full stop.
 */
const RESOURCE_MARKERS = ['host resource pressure', 'host headroom', 'resource pressure'];

/**
 * The stage the reason names, when it names one: a cutover that would not
 * complete is a promotion failure even though the words say "cutover", and
 * a router that is missing is a routing failure.
 */
const STAGE_MARKERS: Array<[FailureClass, string[]]> = [
  ['env_validation', ['environment gate', 'env validation', 'missing environment', 'env vars do not satisfy']],
  ['health', ['not healthy', 'health check', 'readiness', 'did not become healthy', 'stopped answering its health check']],
  ['routing', ['router', 'routers', 'route sync', 'no router', 'unrouted', 'routing']],
  ['promotion', ['cutover', 'promote', 'promotion', 'predecessor']],
  ['docker', ['docker build', 'docker run', 'docker exec', 'no such container', 'image not found', 'oci', 'manifest', 'dockerfile', 'container would not start', 'image export']],
  ['worker_interrupted', ['interrupted', 'process restarted', 'recovered from a crash', 'worker', 'stuck cutover']],
];

export function classifyFailure(reason: string | null | undefined): FailureClass {
  if (!reason) return 'unknown';
  const text = reason.toLowerCase();

  for (const marker of RESOURCE_MARKERS) {
    if (text.includes(marker)) return 'resource';
  }
  for (const [klass, markers] of STAGE_MARKERS) {
    if (markers.some((m) => text.includes(m))) return klass;
  }
  // A timed-out build is a build failure (the 15-minute cap), not a docker
  // failure: the command ran, it just ran too long.
  if (text.includes('timed out') || text.includes('timeout')) return 'build';
  // The default: a build that died in the compiler, the fetch, or the
  // package manager is a `build` failure until proven otherwise.
  return 'build';
}
