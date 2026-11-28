import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Request } from 'express';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiKeyOrJwtGuard } from '@/modules/auth/guards/api-key-or-jwt.guard';
import { ProjectMemberGuard } from '@/modules/auth/guards/project-member.guard';
import { ProjectRegistryService } from '../services/project-registry.service';
import { RegistrySyncService } from '../services/registry-sync.service';
import { AssignPackageDto, ConnectionSettingsDto, ConnectRegistryDto } from '../dto/project-registry.dto';

type Caller = { userId?: string };

/**
 * The registry, at project level.
 *
 * A project's own slice of the shared registry: the accounts it connects,
 * the packages it chooses, and the settings that say what happens when a
 * chosen package gets a new version. Everything is project-scoped — the
 * guard is the membership check, and nothing on these routes ever leaks
 * another project's choices or another account's packages.
 */
@ApiTags('project-registry')
@Controller('projects/:projectId/registry')
@UseGuards(ApiKeyOrJwtGuard, ProjectMemberGuard)
export class ProjectRegistryController {
  constructor(
    private registry: ProjectRegistryService,
    private sync: RegistrySyncService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'The project’s registry: connections, assignments, notices, settings' })
  async overview(@Param('projectId') projectId: string) {
    return this.registry.overview(projectId);
  }

  @Post('accounts')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Connect a registry account: generate one for the project, or verify an existing one' })
  async connect(@Param('projectId') projectId: string, @Body() dto: ConnectRegistryDto, @Req() req: Request) {
    return this.registry.connect(projectId, dto, (req.user as Caller)?.userId);
  }

  @Post('accounts/:accountId/verify')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Re-check that the connection’s credential still opens the registry' })
  async verify(@Param('projectId') projectId: string, @Param('accountId') accountId: string, @Req() req: Request) {
    return this.registry.verify(projectId, accountId, (req.user as Caller)?.userId);
  }

  @Delete('accounts/:accountId')
  @ApiOperation({ summary: 'Disconnect an account from the project (its packages stay published)' })
  async disconnect(@Param('projectId') projectId: string, @Param('accountId') accountId: string, @Req() req: Request) {
    return this.registry.disconnect(projectId, accountId, (req.user as Caller)?.userId);
  }

  @Patch('accounts/:accountId')
  @ApiOperation({ summary: 'The connection’s settings: update policy, where notices are emailed' })
  async settings(
    @Param('projectId') projectId: string,
    @Param('accountId') accountId: string,
    @Body() body: ConnectionSettingsDto,
    @Req() req: Request,
  ) {
    return this.registry.setConnectionSettings(projectId, accountId, body, (req.user as Caller)?.userId);
  }

  @Get('catalogue')
  @ApiOperation({ summary: 'What the registry holds, with the project’s choices marked' })
  async catalogue(
    @Param('projectId') projectId: string,
    @Query('scope') scope?: string,
    @Query('q') query?: string,
  ) {
    return this.registry.catalogue(projectId, scope, query);
  }

  @Post('packages')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Assign a package to the project — the explicit choice, nothing automatic' })
  async assign(@Param('projectId') projectId: string, @Body() dto: AssignPackageDto, @Req() req: Request) {
    return this.registry.assign(projectId, dto, (req.user as Caller)?.userId);
  }

  @Delete('packages/:packageName')
  @ApiOperation({ summary: 'Stop using a package in the project (the registry keeps it)' })
  async unassign(@Param('projectId') projectId: string, @Param('packageName') packageName: string, @Req() req: Request) {
    return this.registry.unassign(projectId, decodeURIComponent(packageName), (req.user as Caller)?.userId);
  }

  @Get('notices')
  @ApiOperation({ summary: 'The project’s package notices, pending and answered' })
  async notices(@Param('projectId') projectId: string) {
    return this.registry.notices(projectId);
  }

  @Post('notices/:noticeId/answer')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Answer a notice: add the package, dismiss it, ignore it, or take an ignore back' })
  async answerNotice(
    @Param('projectId') projectId: string,
    @Param('noticeId') noticeId: string,
    @Body() body: { answer?: 'add' | 'dismiss' | 'ignore' | 'restore' },
    @Req() req: Request,
  ) {
    const answer = body?.answer ?? 'dismiss';
    if (!['add', 'dismiss', 'ignore', 'restore'].includes(answer)) {
      throw new ForbiddenException('That is not a valid answer to a notice');
    }
    return this.registry.answerNotice(projectId, noticeId, answer, (req.user as Caller)?.userId);
  }

  @Post('sync')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Read the registry now: the same pass the watcher makes, on demand' })
  async syncNow(@Param('projectId') projectId: string) {
    return this.sync.runCycle();
  }
}
