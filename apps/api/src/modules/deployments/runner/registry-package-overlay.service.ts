import { Injectable, Logger } from '@nestjs/common';
import { readFileSync, writeFileSync, existsSync } from 'fs';
import { join } from 'path';
import semver from 'semver';
import { PrismaService } from '@/prisma/prisma.service';

export interface OverlayResult {
  /** What this build merged, with the version it merged. */
  merged: Array<{ name: string; version: string }>;
  /** Assigned but not merged, with the reason for each. */
  skipped: Array<{ name: string; reason: string }>;
}

/**
 * The project's chosen registry packages, merged into the build.
 *
 * The repository is the person's: the platform reads it, and never writes
 * it. What the platform *does* own is the build context — the clone that
 * lives for one build — and into it the registry packages the project
 * chose are merged, the same way the platform already writes the
 * Dockerfile and the .npmrc into the same tree.
 *
 * What is merged, and what is not:
 *   - an assigned package that the repository does not declare is added,
 *     pinned to the version the platform knows;
 *   - one the repository already declares, satisfying the project's range,
 *     is left exactly as the person wrote it — the platform does not
 *     rewrite a working declaration;
 *   - an approved update (the project's range moved, deliberately) is
 *     what lands in the next build; nothing moves without that decision;
 *   - every other line of the package.json — the whole of it except the
 *     keys merged here — is byte-for-byte the repository's.
 *
 * The lockfile follows the package.json: the install the buildpack runs
 * (npm's ci falling back to install, pnpm's install) regenerates it in the
 * build when the manifest moved. Nothing in here touches a lockfile by
 * hand, and no second package manager runs against a project.
 */
@Injectable()
export class RegistryPackageOverlayService {
  private readonly logger = new Logger(RegistryPackageOverlayService.name);

  constructor(private prisma: PrismaService) {}

  async apply(opts: {
    projectId: string;
    workspace: string;
    buildTarget?: string;
    onLog?: (line: string) => void;
  }): Promise<OverlayResult> {
    const rows = await this.prisma.projectPackageAssignment.findMany({
      where: { projectId: opts.projectId },
    });
    if (rows.length === 0) {
      return { merged: [], skipped: [] };
    }

    // The manifest the buildpack's install reads: the monorepo app's when
    // the project names one, the repository root's otherwise.
    const manifestPath = join(
      opts.workspace,
      opts.buildTarget && opts.buildTarget.trim() !== '' ? opts.buildTarget : '',
      'package.json',
    );
    if (!existsSync(manifestPath)) {
      const note =
        'The project chose registry packages, but its build has no package.json to merge them into — they are not in this build.';
      opts.onLog?.(`[registry] ${note}`);
      this.logger.warn(`[registry] ${opts.projectId}: ${note}`);
      return {
        merged: [],
        skipped: rows.map((row) => ({ name: row.packageName, reason: 'no package.json in the build' })),
      };
    }

    let manifest: {
      dependencies?: Record<string, string>;
      [key: string]: unknown;
    };
    try {
      manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    } catch (err) {
      opts.onLog?.(
        `[registry] The build's package.json cannot be read (${(err as Error).message}); the chosen packages are not merged.`,
      );
      return {
        merged: [],
        skipped: rows.map((row) => ({ name: row.packageName, reason: 'the manifest could not be read' })),
      };
    }

    const dependencies = (manifest.dependencies ??= {});
    const merged: Array<{ name: string; version: string }> = [];
    const skipped: Array<{ name: string; reason: string }> = [];

    for (const row of rows) {
      const name = row.packageName;
      const declared = dependencies[name];

      // Where the choice points: an explicit range the project set, or the
      // newest version the registry reported.
      const target =
        row.desiredVersionRange && row.desiredVersionRange !== 'latest'
          ? row.desiredVersionRange
          : (row.latestVersion ?? 'latest');

      if (declared === undefined) {
        dependencies[name] = target;
        merged.push({ name, version: target });
        continue;
      }

      // The repository declared it. A range the repository wrote is the
      // repository's word, and it is left exactly as written.
      const declaredExact = semver.valid(declared);
      if (declaredExact === null) {
        skipped.push({ name, reason: `declared as the range ${declared} by the repository; a range it wrote is left as written` });
        continue;
      }

      // No range of its own: the platform only adds what is missing, and
      // rewrites nothing the person declared.
      if (!row.desiredVersionRange) {
        skipped.push({ name, reason: `declared as ${declared} by the repository; the project set no range to move it` });
        continue;
      }

      // A range the project set, and the declaration satisfies it: the
      // declaration already does what the project wants.
      if (semver.satisfies(declaredExact, row.desiredVersionRange, { includePrerelease: true })) {
        skipped.push({ name, reason: `the repository's ${declared} already satisfies ${row.desiredVersionRange}` });
        continue;
      }

      // The range moved because a human approved the update. The major
      // version must not cross without that explicit move.
      const targetVersion = semver.coerce(target);
      if (targetVersion && semver.major(targetVersion) > semver.major(declaredExact)) {
        skipped.push({
          name,
          reason: `moving ${declared} to ${target} crosses a major version; only an explicit range the project set may do that`,
        });
        continue;
      }

      dependencies[name] = target;
      merged.push({ name, version: target });
    }

    if (merged.length > 0) {
      writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
      opts.onLog?.(
        `[registry] Merged ${merged.length} chosen package${merged.length === 1 ? '' : 's'} into the build: ${merged.map((m) => `${m.name}@${m.version}`).join(', ')}`,
      );
      for (const skip of skipped) {
        opts.onLog?.(`[registry] Left ${skip.name} as the repository declared it: ${skip.reason}`);
      }
      this.logger.log(`[registry] ${opts.projectId}: merged ${merged.map((m) => m.name).join(', ')}`);
    } else if (skipped.length > 0) {
      opts.onLog?.(
        `[registry] No changes: ${skipped.map((s) => s.name).join(', ')} stayed as the repository declared them`,
      );
    }

    return { merged, skipped };
  }

  /**
   * The build ran with these merged in: the running application now
   * carries them, which is the moment an update stops being "pending" and
   * starts being real.
   */
  async markMerged(projectId: string, merged: Array<{ name: string; version: string }>): Promise<void> {
    for (const entry of merged) {
      await this.prisma.projectPackageAssignment.updateMany({
        where: { projectId, packageName: entry.name },
        data: {
          installedVersion: entry.version,
          syncState: 'SYNCHRONIZED',
          lastSyncedAt: new Date(),
          lastError: null,
        },
      });
    }
  }
}
