import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { ApiKeyOrJwtGuard } from '@/modules/auth/guards/api-key-or-jwt.guard';
import { ProjectMemberGuard } from '@/modules/auth/guards/project-member.guard';
import { ProjectAccessService } from '@/modules/projects/services/project-access.service';
import { InstantProvisioningService } from '../services/instant-provisioning.service';
import { InstantAppConfigService } from '../services/instant-app-config.service';
import { InstantHealthService } from '../services/instant-health.service';
import { InstantAdminService } from '../services/instant-admin.service';

/** The roles that may touch the data plane's credential and its bulk data. */
const DATA_PLANE_ADMIN_ROLES = ['owner', 'admin'] as const;

/**
 * The Instant app behind a project — the project's data plane.
 *
 * The platform's own API is the operator's console (deployments, queues,
 * domains, mail); these endpoints are the seam where an application's data
 * leaves the platform and goes to Instant, which is where its permissions
 * are enforced.
 */
@ApiTags('instant')
@Controller('projects/:projectId/instant')
@UseGuards(ApiKeyOrJwtGuard, ProjectMemberGuard)
@ApiBearerAuth()
export class InstantController {
  constructor(
    private instant: InstantProvisioningService,
    private appConfig: InstantAppConfigService,
    private health: InstantHealthService,
    private admin: InstantAdminService,
    private access: ProjectAccessService,
  ) {}

  /** The caller's role check for the data plane's sensitive operations. */
  private async requireDataPlaneRole(req: Request, projectId: string): Promise<void> {
    const user = req.user as { userId: string; projectId?: string };
    await this.access.checkPermission(
      user.userId,
      projectId,
      [...DATA_PLANE_ADMIN_ROLES],
      user.projectId,
    );
  }

  @Get()
  @ApiOperation({ summary: "The project's Instant app, and whether Instant is available" })
  async get(@Param('projectId') projectId: string) {
    const app = await this.instant.get(projectId);
    // The app the operator points at through their own env vars (their
    // existing session), and whether it has diverged from the app the
    // platform linked — the "linked a duplicate, the app uses my own" case.
    const operator = await this.instant.operatorInstantApp(projectId);
    // The data plane's own state: up/down, and if it dropped, when. This is
    // what turns "the sign-in route is 500ing" into "the data plane flapped
    // at 10:05–10:14" — a fact the platform read, not a guess.
    const dataPlane = await this.health.probe();
    return {
      available: this.appConfig.isConfigured(),
      dashboardUrl: this.appConfig.dashboardUrl(),
      app,
      envAppId: operator?.appId ?? null,
      mismatch: !!(operator?.appId && app && operator.appId !== app.appId),
      dataPlane,
    };
  }

  @Get('health')
  @ApiOperation({
    summary:
      'The Instant data plane’s own state: up/degraded/down, the host, and its last flap — for an app to distinguish "the data plane dropped" from "our bug"',
  })
  async dataPlaneHealth(@Param('projectId') projectId: string) {
    return this.health.probe();
  }

  @Post()
  @ApiOperation({ summary: 'Provision an Instant app for the project' })
  async provision(
    @Req() req: Request,
    @Param('projectId') projectId: string,
    @Body() body: { title?: string },
  ) {
    const user = req.user as { userId: string };
    return this.instant.provision(projectId, user.userId, body.title);
  }

  @Post('link')
  @ApiOperation({
    summary:
      'Point the project at an Instant app that already exists (the operator\'s own session), verified with its admin token',
  })
  async link(
    @Req() req: Request,
    @Param('projectId') projectId: string,
    @Body() body: { appId: string; adminToken: string; title?: string },
  ) {
    const user = req.user as { userId: string };
    return this.instant.link(
      projectId,
      user.userId,
      body.appId,
      body.adminToken,
      body.title,
    );
  }

  @Delete()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Delete the Instant app and everything in it' })
  async unlink(@Req() req: Request, @Param('projectId') projectId: string) {
    const user = req.user as { userId: string };
    await this.instant.unlink(projectId, user.userId);
    return { deleted: true };
  }

  @Get('config')
  @ApiOperation({ summary: 'The configuration a deployed application needs to reach its data plane' })
  async config(@Param('projectId') projectId: string) {
    return this.appConfig.forProject(projectId);
  }

  /**
   * The data plane's own credential, shown once: the admin token the Instant
   * CLI and this platform's import routes run on. Owner and admin only —
   * it is the app's full-privilege credential, so a developer gets 403,
   * which is the answer to "who is allowed to see my app's back door?".
   */
  @Get('admin-token')
  @ApiOperation({
    summary:
      'The app admin token, shown once (owner/admin only). The CLI and the bulk import run on it; store it where your secret store lives.',
  })
  async revealAdminToken(@Req() req: Request, @Param('projectId') projectId: string) {
    await this.requireDataPlaneRole(req, projectId);
    const user = req.user as { userId: string };
    const { appId, adminToken } = await this.admin.revealAdminToken(projectId, user.userId);
    return {
      appId,
      adminToken,
      note: 'Shown once, in this response only — it is not written back to the platform. Store it like any other secret.',
    };
  }

  /**
   * A fresh admin token. Instant replaces the app's token atomically, so the
   * old value dies at Instant the moment this returns — but the platform's
   * own routes (the CLI, the bulk import, the count) keep accepting it for a
   * configurable grace window and forward it as the new value (R11). The
   * response carries the new token, the old one, and when the old one finally
   * stops being accepted here.
   */
  @Post('admin-token/rotate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Replace the app admin token (owner/admin only). The old token stops working at Instant when this returns, but the platform keeps accepting it for the grace window; the response carries both tokens, the window, and when it closes.',
  })
  async rotateAdminToken(
    @Req() req: Request,
    @Param('projectId') projectId: string,
    @Body() body: { graceMinutes?: number },
  ) {
    await this.requireDataPlaneRole(req, projectId);
    const user = req.user as { userId: string };
    const { appId, adminToken, previousToken, graceMinutes, graceUntil } =
      await this.admin.rotateAdminToken(projectId, user.userId, body?.graceMinutes);
    return {
      appId,
      adminToken,
      previousToken,
      graceMinutes,
      graceUntil,
      note: `The old token still works on this platform's routes until ${graceUntil ?? 'it does not — the grace window is off'}; update every credential that still holds it by then (deployed app env, CLI logins).`,
    };
  }

  /**
   * The data plane's shape without its data: the schema, the attribute
   * table and the permission rules. The first half of a migration — the
   * far side recreates the app from this, then the rows follow.
   */
  @Get('export')
  @ApiOperation({
    summary:
      "The app's schema, attribute table and permission rules — the shape of the data plane, ready to recreate on the far side of a migration.",
  })
  async exportSchema(@Param('projectId') projectId: string) {
    return this.admin.exportSchema(projectId);
  }

  /**
   * Bulk import: a batch of transact steps, written as the app's admin.
   *
   * The steps are Instant's `:db/insert` / `:db/update` maps — what
   * `instantself`'s import already speaks. The batch is one call; the loop,
   * the pacing and the resumption after a rate limit are the caller's, and
   * they are resumable because the write is idempotent per row id.
   */
  @Post('import')
  @ApiOperation({
    summary:
      'Transact a batch of rows into the app, as its admin (the bulk import half of a migration)',
  })
  async importRows(
    @Req() req: Request,
    @Param('projectId') projectId: string,
    @Body()
    body: {
      steps?: unknown[];
      adminToken?: string;
    },
  ) {
    await this.requireDataPlaneRole(req, projectId);
    const user = req.user as { userId: string };
    return this.admin.importRows(projectId, user.userId, body?.steps ?? [], body?.adminToken);
  }

  /**
   * The count a migration is checked against: how many rows of one entity
   * the app holds now. Read as the app's admin; the read is paged with a
   * high limit, so a full page answers as a floor (`complete: false`), not
   * as the whole table.
   */
  @Post('count')
  @ApiOperation({ summary: "How many rows one entity holds — the import's target number" })
  async countEntity(
    @Req() req: Request,
    @Param('projectId') projectId: string,
    @Body() body: { entity: string; adminToken?: string; limit?: number },
  ) {
    await this.requireDataPlaneRole(req, projectId);
    if (!body?.entity) return { error: 'entity is required' };
    return this.admin.countEntity(
      projectId,
      body.entity,
      body.adminToken,
      typeof body.limit === 'number' ? body.limit : 100_000,
    );
  }
}
