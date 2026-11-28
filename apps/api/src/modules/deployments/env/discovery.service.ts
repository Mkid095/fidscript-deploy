import { Injectable } from '@nestjs/common';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EnvRequirement, MANIFEST_SOURCE } from './types';
import {
  ENV_KEY_RE,
  ENV_EXAMPLE_FILES,
  COMPOSE_FILE_NAMES,
  parseDockerfileEnv,
  parseEnvFileText,
  scanComposeFile,
} from './parse';
import { adaptersFor } from './adapters';

/**
 * Finding out what variables a deployment's application wants.
 *
 * The platform reads the repository's own declarations — the env example
 * files, the Dockerfile, the compose files — at the roots that matter to
 * *this* deployment (the build target first, then the repository root),
 * and the operator's manifest last, winning over anything the files say.
 *
 * Three rules keep it honest:
 *
 * - **Names only.** An example file may carry placeholders or real values;
 *   neither is recorded. What comes out of discovery is which variable,
 *   where it was found, and how much the platform trusts that finding.
 * - **Nothing is assumed.** A valued example is optional. An empty one is a
 *   *candidate* — probably required, marked conditional so it warns and
 *   never hard-fails on a guess. Only an explicit annotation or the
 *   operator's manifest makes a variable required.
 * - **A deployment sees its own tree.** In a monorepo the build target's
 *   declarations are scanned after the root's and win the merge, and a
 *   variable declared only for a sibling application is not a
 *   requirement of this one: the scan never reaches into a directory it
 *   is not building.
 */

/** The env example files a repository keeps for its operators. */
export { ENV_EXAMPLE_FILES, COMPOSE_FILE_NAMES } from './parse';

export interface DiscoverOptions {
  /** The prepared source tree. */
  workspace: string;
  /** The monorepo build target root, when one is set. */
  buildTarget?: string;
  /** The detected framework id — picks the classification adapters. */
  framework?: string;
  /** The operator's manifest (BuildConfig.envRequirements), when set. */
  manifest?: EnvRequirement[] | null;
}

export interface DiscoveryResult {
  /** The variables this deployment wants, merged and classified. */
  requirements: EnvRequirement[];
  /** The env example files the scan actually read (for the report). */
  envExampleFilesFound: string[];
  dockerfileFound: boolean;
  composeFilesFound: string[];
  /**
   * Compose `env_file:` names referenced but not present at the compose
   * file's own root — a file the deployment pulls in that is not there.
   */
  missingEnvFiles: string[];
}

@Injectable()
export class EnvDiscoveryService {
  /**
   * Discover the requirements for one deployment.
   *
   * Pure over the filesystem under `workspace` plus the manifest — no
   * provider, no runner: the pre-flight endpoint and the runner gate call
   * the same function on the same tree and get the same answer.
   */
  discover(opts: DiscoverOptions): DiscoveryResult {
    const { workspace, buildTarget, framework, manifest } = opts;

    // The target root when it exists; the repository root always. The
    // target is scanned last so its findings win the merge.
    const targetRoot =
      buildTarget && existsSync(join(workspace, buildTarget))
        ? buildTarget
        : undefined;
    const roots: Array<{ dir: string; rel: string }> = [
      { dir: workspace, rel: '.' },
      ...(targetRoot ? [{ dir: join(workspace, targetRoot), rel: targetRoot }] : []),
    ];

    const envExampleFilesFound: string[] = [];
    const composeFilesFound: string[] = [];
    let dockerfileFound = false;
    const found = new Map<string, { req: EnvRequirement; root: number }>();

    /**
     * Merge one finding. An explicit word beats an inference regardless of
     * which root it came from (`@required` in the shared root file still
     * binds a service that merely shows a value for the same key); a
     * tie goes to the later root, which is the closer one.
     */
    const upsert = (req: EnvRequirement, rootIndex: number): void => {
      const existing = found.get(req.key);
      if (
        !existing ||
        STRENGTH[req.classification] > STRENGTH[existing.req.classification] ||
        (STRENGTH[req.classification] === STRENGTH[existing.req.classification] &&
          rootIndex >= existing.root)
      ) {
        found.set(req.key, { req, root: rootIndex });
      }
    };

    const label = (root: { rel: string }, fileName: string): string =>
      root.rel === '.'
        ? fileName
        : `${fileName} (${root.rel})`;

    roots.forEach((root, rootIndex) => {
      // ── Env example files ──
      for (const name of ENV_EXAMPLE_FILES) {
        const path = join(root.dir, name);
        if (!existsSync(path)) continue;
        envExampleFilesFound.push(label(root, name));
        let entries;
        try {
          entries = parseEnvFileText(readFileSync(path, 'utf8'));
        } catch {
          continue; // A file that cannot be read is not a discovery failure.
        }
        for (const entry of entries) {
          const { classification, required } = classifyEnvEntry(entry);
          upsert(
            {
              key: entry.key,
              source: label(root, name),
              classification,
              required,
              stage: 'both',
              visibility: 'internal',
              ...(entry.annotation
                ? {
                    note:
                      entry.annotation === 'required'
                        ? 'marked @required in the repository'
                        : 'marked @optional in the repository',
                  }
                : !entry.hasValue
                  ? { note: 'the example leaves it empty' }
                  : {}),
            },
            rootIndex,
          );
        }
      }

      // ── Dockerfile (hints only) ──
      const dfPath = join(root.dir, 'Dockerfile');
      if (existsSync(dfPath)) {
        dockerfileFound = true;
        try {
          for (const entry of parseDockerfileEnv(readFileSync(dfPath, 'utf8'))) {
            upsert(
              {
                key: entry.key,
                source: label(root, 'Dockerfile'),
                classification: entry.hasDefault ? 'optional' : 'conditional',
                required: !entry.hasDefault,
                // Declared for the build: an ARG is read while the image
                // is made, an ENV is baked into it.
                stage: 'build',
                visibility: 'internal',
                ...(entry.default ? { default: entry.default } : {}),
                note: entry.hasDefault
                  ? 'declared in the Dockerfile, with a default'
                  : 'declared in the Dockerfile without a default',
              },
              rootIndex,
            );
          }
        } catch {
          // A file that cannot be read is not a discovery failure.
        }
      }

      // ── Compose files ──
      for (const name of COMPOSE_FILE_NAMES) {
        const path = join(root.dir, name);
        if (!existsSync(path)) continue;
        composeFilesFound.push(label(root, name));
        let text: string;
        try {
          text = readFileSync(path, 'utf8');
        } catch {
          continue;
        }
        const scan = scanComposeFile(text);
        const where = label(root, name);
        for (const [key, { hasDefault }] of scan.interpolation) {
          upsert(
            {
              key,
              source: `${where} (interpolation)`,
              classification: hasDefault ? 'optional' : 'conditional',
              required: !hasDefault,
              // Read when the compose file is rendered, on the host —
              // build time, not container time.
              stage: 'build',
              visibility: 'internal',
              note: hasDefault
                ? 'compose interpolation with a default'
                : 'compose interpolation — needed to render the compose file',
            },
            rootIndex,
          );
        }
        for (const key of scan.hostPassThrough) {
          upsert(
            {
              key,
              source: `${where} (container environment)`,
              classification: 'conditional',
              required: true,
              stage: 'runtime',
              visibility: 'internal',
              note: 'the compose file expects it from the host environment',
            },
            rootIndex,
          );
        }
        for (const key of scan.containerEnv) {
          // Declared inside the compose file itself — the deployment is
          // not required to supply it; the operator is offered the name.
          if (scan.hostPassThrough.has(key)) continue;
          upsert(
            {
              key,
              source: `${where} (container environment)`,
              classification: 'optional',
              required: false,
              stage: 'runtime',
              visibility: 'internal',
              note: 'declared in the compose file',
            },
            rootIndex,
          );
        }

      }
    });

    // The missing-env-file check: a compose `env_file:` name is resolved
    // against its own root — the file the deployment pulls in must be
    // there or in the repository root.
    const missingEnvFiles: string[] = [];
    for (const root of roots) {
      for (const name of COMPOSE_FILE_NAMES) {
        const path = join(root.dir, name);
        if (!existsSync(path)) continue;
        let text: string;
        try {
          text = readFileSync(path, 'utf8');
        } catch {
          continue;
        }
        for (const envFile of scanComposeFile(text).envFiles) {
          const present =
            existsSync(join(root.dir, envFile)) ||
            existsSync(join(workspace, envFile));
          if (!present && !missingEnvFiles.includes(envFile)) {
            missingEnvFiles.push(envFile);
          }
        }
      }
    }

    // ── The manifest: the operator's own word, last and winning ──
    if (manifest && manifest.length > 0) {
      for (const raw of manifest) {
        const key = raw?.key?.trim();
        if (!key || !ENV_KEY_RE.test(key)) continue;
        found.set(key, {
          root: Number.MAX_SAFE_INTEGER,
          req: {
            key,
            source: MANIFEST_SOURCE,
            classification: raw.required ? 'required' : 'optional',
            required: Boolean(raw.required),
            stage: raw.stage ?? 'both',
            visibility: raw.visibility ?? 'internal',
            framework: raw.framework,
            ...(raw.note ? { note: raw.note } : {}),
          },
        });
      }
    }

    // ── Adapters: what the framework itself means ──
    const adapters = adaptersFor(framework);
    for (const [key, entry] of found) {
      let merged: EnvRequirement = entry.req;
      for (const adapter of adapters) {
        merged = { ...merged, ...(adapter.classify(merged, framework ?? '') ?? {}) };
      }
      found.set(key, {
        root: entry.root,
        req: {
          ...merged,
          key,
          ...(framework && framework !== 'unknown' ? { framework } : {}),
        },
      });
    }

    return {
      requirements: Array.from(found.values())
        .map(({ req }) => req)
        .sort((a, b) => a.key.localeCompare(b.key)),
      envExampleFilesFound,
      dockerfileFound,
      composeFilesFound,
      missingEnvFiles,
    };
  }
}

/** The order a classification is trusted: a hint yields to a guess, a guess to a word. */
const STRENGTH: Record<EnvRequirement['classification'], number> = {
  optional: 0,
  conditional: 1,
  required: 2,
};

/**
 * An env example entry's classification, by what the operator wrote:
 *
 * - `# @required` — required. The operator said so.
 * - `# @optional` — optional. The operator said so.
 * - an empty value — conditional: the example wanted one but did not say
 *   so; it warns, it does not fail.
 * - a value present — optional: the file showed an example, the variable
 *   is offered, not demanded.
 */
function classifyEnvEntry(entry: {
  hasValue: boolean;
  annotation?: 'required' | 'optional';
}): {
  classification: EnvRequirement['classification'];
  required: boolean;
} {
  if (entry.annotation === 'required')
    return { classification: 'required', required: true };
  if (entry.annotation === 'optional')
    return { classification: 'optional', required: false };
  if (!entry.hasValue)
    return { classification: 'conditional', required: true };
  return { classification: 'optional', required: false };
}
