import { PrismaService } from '@/prisma/prisma.service';

/**
 * How a project is addressed in a URL or on the command line, resolved to
 * the one id every service works with.
 *
 * Three addresses name a project, and all three must land on the same id:
 *
 *  - **The full UUID** — `4e407527-b78c-4e5f-acca-f7bebd43ecc1`
 *  - **The slug** — `soostori-e1f845c4` (the console addresses a project
 *    by its slug, the way a person would)
 *  - **A UUID fragment** — `4e407527-b78`, the first 12 characters. The CLI
 *    prints ids truncated to fit the terminal; an operator who copies one
 *    back into the command line should not have to go fetch the full 36.
 *
 * The fragment case is the one that was silently 404ing every project-scoped
 * CLI command. A fragment is only accepted when it is unambiguous: it must
 * match exactly one project, so a two-character fragment is never guessed.
 */

const MIN_FRAGMENT = 8; // at least 8 hex characters, to keep it unambiguous
// Wordy slugs and hex UUID fragments both carry dashes, so the only safe
// way to tell "a truncated id" from "a slug" is to check the fragment's
// shape: hex and dashes only. A slug with letters beyond f is not a
// fragment and is not tried against ids.
const FRAGMENT = /^[0-9a-f-]+$/;

export interface ProjectAddress {
  id: string;
  slug: string;
  /** How the address was recognized — the caller can say what it got. */
  kind: 'uuid' | 'slug' | 'fragment';
}

/** A prisma `select` (or `include`) for the read, so a caller can pull the
 * owner or the settings in the same query instead of a second round trip. */
type ProjectSelect = Record<string, unknown>;

/**
 * Resolve a project address to its row. Returns null when it names no
 * project, or an ambiguous one — the caller turns that into the 404, with
 * a message that says which of the three forms was tried.
 */
export async function resolveProjectAddress(
  prisma: PrismaService,
  raw: string,
  select: ProjectSelect = { id: true, slug: true },
): Promise<Record<string, unknown> | null> {
  const address = raw.trim();
  if (!address) return null;

  // 1. The slug, exact. A slug is the address the console and the API both
  //    already accept, so it comes first.
  const bySlug = await prisma.project.findUnique({
    where: { slug: address },
    select,
  });
  if (bySlug) return bySlug as unknown as Record<string, unknown>;

  // 2. The full id, exact.
  const byId = await prisma.project.findUnique({
    where: { id: address },
    select,
  });
  if (byId) return byId as unknown as Record<string, unknown>;

  // 3. A UUID fragment — short enough that nobody typed it, long enough
  //    that it names at most one project.
  const fragment = address.toLowerCase();
  if (FRAGMENT.test(fragment) && fragment.length >= MIN_FRAGMENT) {
    const candidates = await prisma.project.findMany({
      where: { id: { startsWith: fragment } },
      select,
      take: 2,
    });
    if (candidates.length === 1) {
      return candidates[0] as unknown as Record<string, unknown>;
    }
    // Zero, or more than one: not an address the caller can rely on.
  }

  return null;
}
