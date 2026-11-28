/**
 * The framework adapters.
 *
 * Discovery is framework-agnostic: it reads whatever a repository declares
 * and never assumes the application is a website. An adapter is an
 * optional refinement for the frameworks the platform *does* know — it
 * may re-classify a discovered variable (a public bundler variable is
 * exposed to the browser at build time, not a runtime secret) but it
 * adds no new requirements of its own: a framework that is not in the
 * table gets the generic treatment, and a person's manifest says what is
 * required, full stop.
 */

import { EnvRequirement } from './types';

export interface EnvAdapter {
  /** The adapter's name, as it appears in a report's framework field. */
  name: string;
  /** The detected framework ids this adapter serves. */
  frameworks: string[];
  /**
   * Re-classify a discovered requirement, given the detected framework it
   * was found in. An undefined return leaves the requirement as found.
   */
  classify(req: EnvRequirement, framework: string): Partial<EnvRequirement> | undefined;
}

/**
 * The prefixes a bundler bakes into the client bundle at build time.
 *
 * A variable under one of these is **public by construction** — the value
 * ships to the browser — so it is classified as such, and as exposure,
 * not requirement: nothing is *more required* because a public variable
 * exists, it simply cannot hold a secret.
 */
const PUBLIC_BUNDLER_PREFIXES: Array<{ prefix: string; frameworks: string[] }> = [
  { prefix: 'NEXT_PUBLIC_', frameworks: ['next'] },
  { prefix: 'NUXT_PUBLIC_', frameworks: ['nuxt'] },
  { prefix: 'VITE_', frameworks: ['vite', 'astro', 'sveltekit'] },
];

class PublicBundlerAdapter implements EnvAdapter {
  name = 'public-bundler';
  frameworks = PUBLIC_BUNDLER_PREFIXES.flatMap((entry) => entry.frameworks);

  classify(req: EnvRequirement, framework: string): Partial<EnvRequirement> | undefined {
    const known = PUBLIC_BUNDLER_PREFIXES.find(
      (entry) =>
        entry.frameworks.includes(framework) &&
        req.key.startsWith(entry.prefix),
    );
    if (!known) return undefined;
    return {
      visibility: 'public',
      // Baked in at build; not required for the application to start.
      stage: 'build',
      required: false,
      classification: 'optional',
      note: `exposed to the browser by the ${known.prefix.slice(0, -1)}_ prefix — never put a secret in it`,
    };
  }
}

/**
 * The port a server listens on. The platform health-checks one, and the
 * operator's own port override is the source of truth — so a declared
 * PORT is an optional hint, not a requirement: the platform supplies a
 * default, and one missing is a note, not a failure.
 */
class PortAdapter implements EnvAdapter {
  name = 'port-hint';
  // Anything that listens on a socket.
  frameworks = [
    'next', 'nuxt', 'astro', 'sveltekit', 'vite', 'node',
    'django', 'flask', 'fastapi', 'python',
  ];

  classify(req: EnvRequirement, framework: string): Partial<EnvRequirement> | undefined {
    if (req.key !== 'PORT') return undefined;
    return {
      required: false,
      classification: 'optional',
      stage: 'runtime',
      note: 'the platform supplies a default port when unset',
    };
  }
}

/** The catch-all: classification found in the file stands as found. */
class GenericAdapter implements EnvAdapter {
  name = 'generic';
  frameworks: string[] = [];
  classify(_req: EnvRequirement, _framework: string): Partial<EnvRequirement> | undefined {
    return undefined;
  }
}

const GENERIC = new GenericAdapter();
const ADAPTERS: EnvAdapter[] = [new PublicBundlerAdapter(), new PortAdapter(), GENERIC];

/**
 * The adapters that speak to a detected framework, in application order —
 * specific first, the generic last (it returns undefined and changes
 * nothing, and sits there so the registry is never empty).
 */
export function adaptersFor(framework?: string): EnvAdapter[] {
  if (!framework) return [GENERIC];
  return ADAPTERS.filter(
    (adapter) =>
      adapter.frameworks.length === 0 ||
      adapter.frameworks.includes(framework),
  );
}
