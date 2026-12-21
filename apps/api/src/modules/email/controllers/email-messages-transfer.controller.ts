/**
 * Message transfer — export and import of a project's mail record.
 *
 * Export writes the project's whole message record (inbound and outbound)
 * as a versioned JSON document, streamed to the client as a download.
 * Import accepts the same document back and writes its rows into the
 * record only — no mail is sent, so a backup round-trips cleanly and a
 * migration moves history without touching the wire.
 *
 * Both paths are the message record (the platform's own rows), not a live
 * folder view of the mailbox provider, and both are BaaS-reachable: a
 * session, or a project key, or a sending key.
 */
import {
  Controller, Get, Post, Body, Param, Req, UseGuards, ForbiddenException,
} from '@nestjs/common';
import { Res } from '@nestjs/common';
import { Request, Response } from 'express';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { ApiKeyOrJwtGuard } from '@/modules/auth/guards/api-key-or-jwt.guard';
import { assertEmailKeyAccess } from '@/modules/email/guards/email-key-access';
import { ScopeGuard } from '@/modules/auth/guards/scope-guard';
import { RequireScope } from '@/modules/auth/decorators/require-scope.decorator';
import { ProjectMemberGuard } from '@/modules/auth/guards/project-member.guard';
import { EmailMessageService } from '@/modules/email/services/message.service';
import { ImportEmailMessagesDto } from '@/modules/email/dto/import-email-messages.dto';

@ApiTags('email-messages')
@Controller('projects/:projectId/email')
@UseGuards(ApiKeyOrJwtGuard, ScopeGuard, ProjectMemberGuard)
@ApiBearerAuth()
export class EmailMessagesTransferController {
  constructor(private messageService: EmailMessageService) {}

  @Get('messages/export')
  @RequireScope('email:read')
  @ApiOperation({
    summary:
      "Download the project's whole mail record — inbound and outbound — as a JSON file. Read-only.",
  })
  async exportMessages(
    @Req() req: Request,
    @Param('projectId') projectId: string,
    @Res() res: Response,
  ) {
    this.assertCanAccessProject(req, projectId);

    const doc = await this.messageService.exportMessages(projectId);
    res.setHeader('Content-Type', 'application/json');
    res.setHeader(
      'Content-Disposition',
      'attachment; filename="email-messages.json"',
    );
    res.send(JSON.stringify(doc));
  }

  @Post('messages/import')
  @RequireScope('email:write')
  @ApiOperation({
    summary:
      "Import a message export (the template shape) into the project's record. Record-only: no mail is sent.",
  })
  async importMessages(
    @Req() req: Request,
    @Param('projectId') projectId: string,
    @Body() dto: ImportEmailMessagesDto,
  ) {
    this.assertCanAccessProject(req, projectId);
    return this.messageService.importMessages(projectId, dto);
  }

  private assertCanAccessProject(req: Request, projectId: string): void {
    assertEmailKeyAccess(req, projectId);
  }
}
