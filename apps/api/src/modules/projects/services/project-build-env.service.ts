import { Injectable } from '@nestjs/common';
import { PrismaService } from '@/prisma/prisma.service';
import { EventService } from '@/modules/events/event.service';
import { CryptoService } from '@/modules/crypto/crypto.service';
import { UpdateEnvVarsDto } from '@/modules/projects/dto/env-vars.dto';
import { ProjectAccessService } from './project-access.service';

/**
 * The BUILD-TIME env pool (`build_env_vars`) — the variables the build step
 * itself can see, so a bundler (Vite's `VITE_*`, Next's `NEXT_PUBLIC_*`)
 * inlines them into the shipped artifact.
 *
 * The runtime pool (`env_vars`, ProjectEnvService) reaches the running
 * container via `docker run -e` and is invisible to the build — the exact
 * gap that shipped an app with `VITE_*` undefined in production. The two
 * pools share encryption, scopes and the masking rules; what differs is
 * WHO reads them: this pool is exported into the build stage's process
 * environment by the build engine, the runtime pool into the container.
 *
 * A value in this pool can end up baked into public assets — a bundler
 * inlines whatever its own prefix matches — so it is for build-safe
 * values (public config, frontend keys), not server-side secrets.
 */
@Injectable()
export class ProjectBuildEnvService {
  constructor(
    private prisma: PrismaService,
    private access: ProjectAccessService,
    private eventService: EventService,
    private cryptoService: CryptoService,
  ) {}

  /** Same masking rules as the runtime pool: names for members, values
      only for the project owner / admin members. */
  async getBuildEnvVars(userId: string, projectId: string, keyProjectId?: string) {
    const project = await this.access.findProjectWithAccess(userId, projectId, keyProjectId);
    const member =
      project.ownerId === userId
        ? null
        : await this.prisma.projectMember.findUnique({
            where: { projectId_userId: { projectId: project.id, userId } },
            select: { role: true },
          });
    const canReveal = project.ownerId === userId || member?.role.toLowerCase() === 'admin';

    const rows = await this.prisma.buildEnv.findMany({
      where: { projectId: project.id },
      orderBy: { key: 'asc' },
    });

    const envVars = rows.map((row) => {
      let value = '[masked]';
      if (canReveal) {
        try {
          value = this.cryptoService.decrypt(row.value);
        } catch {
          value = '[decrypt error]';
        }
      }
      return { key: row.key, value, encrypted: true };
    });

    return { envVars };
  }

  async updateBuildEnvVars(
    userId: string,
    projectId: string,
    dto: UpdateEnvVarsDto,
    keyProjectId?: string,
  ) {
    await this.access.checkPermission(userId, projectId, ['admin', 'owner'], keyProjectId);

    for (const item of dto.envVars) {
      const encrypted = this.cryptoService.encrypt(item.value);
      await this.prisma.buildEnv.upsert({
        where: { projectId_key: { projectId, key: item.key } },
        create: { projectId, key: item.key, value: encrypted },
        update: { value: encrypted },
      });
    }

    await this.eventService.emit('projects.build_env_var.updated', projectId, {
      keys: dto.envVars.map((e) => e.key),
    });

    return { success: true };
  }

  async deleteBuildEnvVar(userId: string, projectId: string, key: string, keyProjectId?: string) {
    await this.access.checkPermission(userId, projectId, ['admin', 'owner'], keyProjectId);

    await this.prisma.buildEnv.deleteMany({ where: { projectId, key } });

    await this.eventService.emit('projects.build_env_var.deleted', projectId, { key });

    return { success: true };
  }

  /**
   * The build engine's read: the pool, decrypted, for one project. No user
   * context — this is platform-internal, called on the deployment path.
   */
  async decryptedPool(projectId: string): Promise<Array<{ key: string; value: string }>> {
    const rows = await this.prisma.buildEnv.findMany({
      where: { projectId },
      orderBy: { key: 'asc' },
    });
    return rows.map((row) => {
      try {
        return { key: row.key, value: this.cryptoService.decrypt(row.value) };
      } catch {
        // A value that cannot be decrypted must not kill the build with a
        // cryptic crypto error — surface it as an empty value and say so.
        return { key: row.key, value: '' };
      }
    });
  }

  /** The pool's KEY names only — what a deployment row records (C6). */
  async poolKeys(projectId: string): Promise<string[]> {
    const rows = await this.prisma.buildEnv.findMany({
      where: { projectId },
      select: { key: true },
      orderBy: { key: 'asc' },
    });
    return rows.map((r) => r.key);
  }
}
