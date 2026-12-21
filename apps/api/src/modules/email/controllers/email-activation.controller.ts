import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Req,
  UseGuards,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { ApiKeyOrJwtGuard } from '@/modules/auth/guards/api-key-or-jwt.guard';
import { ProjectMemberGuard } from '@/modules/auth/guards/project-member.guard';
import { Request } from 'express';
import { EmailActivationService } from '@/modules/email/services/email-activation.service';

/**
 * The self-hosted webmail activation workflow.
 *
 * The console drives it step by step; the background worker + sweeper do the
 * waiting. Every endpoint is idempotent in the sense that the underlying run
 * is a persisted state machine, so a repeated or retried call never restarts
 * the setup from scratch.
 */
@ApiTags('email-activation')
@Controller('projects/:projectId/email/domains/:domainId/activation')
@UseGuards(ApiKeyOrJwtGuard, ProjectMemberGuard)
@ApiBearerAuth()
export class EmailActivationController {
  constructor(private activation: EmailActivationService) {}

  @Post('start')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Begin (or resume) activation: discover the zone, land in confirmation' })
  async start(
    @Param('projectId') projectId: string,
    @Param('domainId') domainId: string,
    @Body() body: { targetUserEmail?: string },
    @Req() req: Request,
  ) {
    const user = req.user as { email?: string; userId?: string } | undefined;
    // The verification mail goes to the acting user's own verified address,
    // never to a mailbox on the domain being activated (that would not prove
    // anything). An explicit body value is honoured when supplied.
    const target = body?.targetUserEmail || user?.email;
    return this.activation.start(projectId, domainId, target ?? '');
  }

  @Post('confirm')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Confirm the switch: write the records + normalise MX, start waiting' })
  confirm(
    @Param('projectId') projectId: string,
    @Param('domainId') domainId: string,
  ) {
    return this.activation.confirm(projectId, domainId);
  }

  @Get()
  @ApiOperation({ summary: 'Current activation state + checklist for this domain' })
  getStatus(
    @Param('projectId') projectId: string,
    @Param('domainId') domainId: string,
  ) {
    return this.activation.statusForDomain(projectId, domainId);
  }

  @Post('confirm-received')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'The user received the verification mail — activate the domain' })
  confirmReceived(
    @Param('projectId') projectId: string,
    @Param('domainId') domainId: string,
  ) {
    return this.activation.confirmReceivedForDomain(projectId, domainId);
  }

  @Post('resend')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Resend the verification mail (rate-limited)' })
  resend(@Param('projectId') projectId: string, @Param('domainId') domainId: string) {
    return this.activation.resendForDomain(projectId, domainId);
  }
}
