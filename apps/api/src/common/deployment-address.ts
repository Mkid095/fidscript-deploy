import { PrismaService } from '@/prisma/prisma.service';

/**
 * How a deployment is addressed in a URL or on the command line, resolved
 * to the one id every service works with — the deployment-side twin of
 * `resolveProjectAddress`, with the same three forms and the same rule:
 *
 *  - **The full UUID** — `a3f1c9d0-…`
 *  - **A UUID fragment** — `a3f1c9d0-…` truncated, first ≥ 8 hex+dash
 *    characters. The CLI prints ids short; an operator who copies one back
 *    should not have to fetch the full 36.
 *
 * There is no slug form: a deployment is not addressed by a name a person
 * would type, only by an id the platform gave it.
 *
 * The fragment case is the one that was 404ing the deployment routes:
 * `GET projects/:projectId/deployments/:id` did a raw `findUnique({ id })`,
 * so a truncated id from the terminal never found its row. A fragment is
 * only accepted when it is unambiguous — it must match exactly one
 * deployment **of the caller's project**, so it is both short and safe.
 */

const MIN_FRAGMENT = 8;
// Hex and dashes only, the way a UUID fragment looks.
const FRAGMENT = /^[0-9a-f-]+$/;

export type DeploymentAddressKind = 'uuid' | 'fragment';

export interface DeploymentAddress {
  id: string;
  kind: DeploymentAddressKind;
}

/**
 * Resolve a deployment address within a project. Returns null when it names
 * no deployment the caller can see — the caller turns that into the 404.
 */
export async function resolveDeploymentAddress(
  prisma: PrismaService,
  projectId: string,
  raw: string,
): Promise<DeploymentAddress | null> {
  const address = raw.trim();
  if (!address) return null;

  // 1. The full id, exact — and only this caller's.
  const byId = await prisma.deployment.findUnique({
    where: { id: address },
    select: { id: true, projectId: true },
  });
  if (byId && byId.projectId === projectId) {
    return { id: byId.id, kind: 'uuid' };
  }

  // 2. A fragment — hex and dashes, at least eight characters long enough
  //    to name at most one row, scoped to the caller's project.
  const fragment = address.toLowerCase();
  if (FRAGMENT.test(fragment) && fragment.length >= MIN_FRAGMENT) {
    const candidates = await prisma.deployment.findMany({
      where: { projectId, id: { startsWith: fragment } },
      select: { id: true },
      take: 2,
    });
    if (candidates.length === 1) {
      return { id: candidates[0].id, kind: 'fragment' };
    }
    // Zero, or more than one: not an address the caller can rely on.
  }

  return null;
}
