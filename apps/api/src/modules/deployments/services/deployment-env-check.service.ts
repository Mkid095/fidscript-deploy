import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { PrismaService } from '@/prisma/prisma.service';
import { CryptoService } from '@/modules/crypto/crypto.service';
import { InstantAppConfigService } from '@/modules/instant/services/instant-app-config.service';
import { UserGithubService } from '@/modules/app-auth/services/user-github.service';
import { DockerBuildWorkspaceService } from '../providers/docker-build-workspace.service';
import { EnvDiscoveryService } from '../env/discovery.service';
import { EnvValidationService } from '../env/validation.service';
import {
  MANIFEST_SOURCE,
  redactReport,
  type EnvValidationResult,
  type EnvRequirement,
  type EnvGateMode,
} from '../env/types';

const execFileAsync = promisify(execFile);

/**
 * The pre-flight check.
 *
 * The gate in the runner is the authoritative one — it decides what a
 * deployment may do. This is its advisory twin: it answers "what will the
 * gate say if I deploy right now, with the variables as they stand?", so
 * the operator can read the answer on the project screen and set the
 * missing variables before the build has to name them.
 *
 * It runs the very same discovery and validation over the very same
 * snapshot the runner builds — the project's encrypted variables, the
 * linked data plane, the draft values the wizard is holding, and the
 * operator's own manifest — so the advice and the verdict agree about
 * what is required. What it returns is redacted: names, the misses, the
 * warnings. A value the operator just typed in the wizard does not come
 * back out of this endpoint.
 */
@Injectable()
export class DeploymentEnvCheckService {
  constructor(
    private prisma: PrismaService,
    private crypto: CryptoService,
    private instantConfig: InstantAppConfigService,
    private github: UserGithubService,
    private workspace: DockerBuildWorkspaceService,
    private discovery: EnvDiscoveryService,
    private validation: EnvValidationService,
  ) {}

  /**
   * The pre-flight answer for one project, with optional draft values.
   *
   * `draftEnvVars` are values the operator is holding in the wizard and
   * has not saved yet: the check answers for the deployment as it would
   * stand if they were, so "set them and deploy" is a single step.
   */
  async check(
    projectId: string,
    draftEnvVars: Record<string, string> = {},
  ): Promise<{ report: EnvValidationResult; missing: string[] }> {
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      select: { id: true, ownerId: true, sourceRepo: true, sourceBranch: true, deletedAt: true },
    });
    if (!project || project.deletedAt) throw new NotFoundException('Project not found');

    const buildConfig = await this.prisma.buildConfig.findUnique({
      where: { projectId },
    });

    // The snapshot the gate will validate: the project's own variables,
    // the data plane linked to them, and the draft values — in that
    // precedence order, each labeled with its scope. Values stay in the
    // snapshot for the conflict comparison and never leave it.
    const snapshot = await this.snapshot(project.id, draftEnvVars);
    const source = await this.resolveSource(project.id, project.ownerId, project);

    const ws = this.workspace.prepareWorkspace();
    try {
      if (source.type === 'git') {
        await this.workspace.fetchGitSource({
          url: source.url,
          branch: source.branch,
          credentials: source.credentials,
          workspace: ws,
        });
      } else {
        await this.workspace.fetchArchiveSource({
          projectId,
          bucketId: source.archiveBucketId!,
          objectKey: source.archiveObjectKey!,
          workspace: ws,
        });
      }

      // The commit the check runs against — the freshness anchor, when
      // the source is git; an archive has no commit and carries none.
      const commitSha =
        source.type === 'git' ? await this.head(ws).catch(() => undefined) : undefined;

      const found = this.discovery.discover({
        workspace: ws,
        buildTarget: buildConfig?.buildTarget ?? undefined,
        manifest: this.manifestOf(buildConfig),
      });

      const result = this.validation.validate({
        requirements: found.requirements,
        available: snapshot,
        gate: gateOf(buildConfig),
        environment: 'production',
        service: buildConfig?.buildTarget ?? 'root',
        ...(commitSha ? { commitSha } : {}),
        ...(buildConfig
          ? { configRevision: `${buildConfig.id}:${buildConfig.updatedAt.toISOString()}` }
          : {}),
        ...(found.missingEnvFiles.length ? { missingEnvFiles: found.missingEnvFiles } : {}),
      });

      const missing = Array.from(
        new Set(
          result.errors
            .map((error) => error.key)
            .filter((key): key is string => Boolean(key)),
        ),
      );
      return { report: redactReport(result), missing };
    } catch (err) {
      // A source that cannot be read is not a failure of the check: it is
      // said, with the reason, and the operator is left to the gate.
      if (err instanceof BadRequestException || err instanceof NotFoundException) throw err;
      throw new BadRequestException(
        `The environment check could not read the source: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      this.workspace.cleanupWorkspace(ws);
    }
  }

  /** The operator's own requirements, the way the runner folds them: the manifest, and the legacy names-only list. */
  private manifestOf(
    buildConfig: {
      envRequirements?: unknown;
      requiredEnvVars?: string[] | null;
    } | null,
  ): EnvRequirement[] | null {
    if (!buildConfig) return null;
    const manifest: EnvRequirement[] = [
      ...(Array.isArray(buildConfig.envRequirements)
        ? (buildConfig.envRequirements as unknown as EnvRequirement[])
        : []),
      ...(buildConfig.requiredEnvVars ?? []).map(
        (key): EnvRequirement => ({
          key,
          source: MANIFEST_SOURCE,
          classification: 'required',
          required: true,
          stage: 'both',
          visibility: 'internal',
        }),
      ),
    ];
    return manifest.length ? manifest : null;
  }

  /**
   * The source the next deployment would build: the last release's
   * encoding, or the project's own. The encoding is the one the runner
   * reads — "archive://<bucket>/<key>" for an archive, the raw URL for
   * git, a "?dockerfile=" query when the build uses a custom Dockerfile.
   */
  private async resolveSource(
    projectId: string,
    ownerId: string,
    project: { sourceRepo?: string | null; sourceBranch: string },
  ) {
    const last = await this.prisma.release.findFirst({
      where: { projectId },
      orderBy: { createdAt: 'desc' },
      select: { sourceUrl: true, branch: true },
    });

    const rawUrl = last?.sourceUrl || project.sourceRepo || '';
    if (!rawUrl) {
      throw new BadRequestException(
        'No source is configured for this project yet — the check has nothing to read',
      );
    }

    // The pre-flight reads the tree, not the build: a custom Dockerfile
    // path in the URL does not enter the check.
    const credentials = await this.github
      .getCloneCredentials(ownerId)
      .catch(() => null);

    const archiveMatch = rawUrl.match(/^archive:\/\/([^/]+)\/(.+?)(?:\?.*)?$/);
    if (archiveMatch) {
      return {
        type: 'archive' as const,
        archiveBucketId: archiveMatch[1],
        archiveObjectKey: archiveMatch[2],
      };
    }

    const gitUrl = rawUrl.split('?')[0];
    return {
      type: 'git' as const,
      url: gitUrl,
      branch: last?.branch || project.sourceBranch || 'main',
      credentials: credentials ?? undefined,
    };
  }

  /**
   * The same merge the runner snapshot uses: the project's own variables,
   * the data plane linked to them, then the draft values the wizard is
   * holding — each kept in its own scope, so an overlap between two
   * scopes is visible to the conflict detection, by name only.
   */
  private async snapshot(
    projectId: string,
    draftEnvVars: Record<string, string>,
  ): Promise<{ key: string; value?: string; source?: string }[]> {
    const projectEnv = await this.prisma.projectEnv.findMany({
      where: { projectId },
    });
    const available: { key: string; value?: string; source?: string }[] = [];
    for (const row of projectEnv) {
      let value: string = row.value;
      try {
        value = this.crypto.decrypt(value);
      } catch {
        // A row that is not encrypted is used as is.
      }
      available.push({ key: row.key, value, source: 'project' });
    }

    const instantEnv = await this.instantConfig
      .environmentFor(projectId)
      .catch(() => null);
    if (instantEnv) {
      const known = new Set(
        projectEnv.map((row) => row.key),
      );
      for (const [key, value] of Object.entries(instantEnv)) {
        if (!known.has(key)) available.push({ key, value, source: 'environment' });
      }
    }

    // The draft values: the deployment's own scope. They count as
    // available, and the values are compared, never reported.
    for (const [key, value] of Object.entries(draftEnvVars)) {
      available.push({ key, value, source: 'deployment' });
    }

    return available;
  }

  /** The HEAD of a fresh clone — the check's freshness anchor, best effort. */
  private async head(ws: string): Promise<string> {
    const { stdout } = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: ws });
    return stdout.trim();
  }
}

/** The gate a project checks at: unset is 'fail' — the new default. */
function gateOf(
  buildConfig: { envGate?: string | null } | null,
): EnvGateMode {
  const gate = buildConfig?.envGate;
  return gate === 'warn' || gate === 'off' ? gate : 'fail';
}
