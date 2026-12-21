/**
 * Email deliverability + reputation control surface.
 *
 * The reputation engine (score / tier / emergencyStop / sendingPaused) and the
 * blocklist sweep existed but were invisible: nothing read `emailDomainReputation`
 * or `emailAbuseEvent`, and the kill-switch fields had no endpoint. This
 * controller is the read + control plane the dashboard feeds off:
 *
 *   GET  reputation                         — every domain's reputation row + recent abuse events
 *   POST reputation/domains/:id/emergency-stop — flip the domain kill switch
 *   POST reputation/domains/:id/pause        — flip manual sending pause
 *   GET  ip-reputation                      — latest outbound-IP blocklist samples (platform-wide)
 *
 * Every control mutates only a domain that belongs to the caller's project.
 */
import {
  Controller, Get, Post, Param, Query, Body, UseGuards, HttpCode, HttpStatus, NotFoundException,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { ApiKeyOrJwtGuard } from '@/modules/auth/guards/api-key-or-jwt.guard';
import { ProjectMemberGuard } from '@/modules/auth/guards/project-member.guard';
import { PrismaService } from '@/prisma/prisma.service';
import { EmailReputationService } from '@/modules/email/services/email-reputation.service';
import { EmailWarmupService } from '@/modules/email/services/email-warmup.service';

@ApiTags('email-reputation')
@Controller('projects/:projectId/email')
@UseGuards(ApiKeyOrJwtGuard, ProjectMemberGuard)
@ApiBearerAuth()
export class EmailReputationController {
  constructor(
    private prisma: PrismaService,
    private reputation: EmailReputationService,
    private warmup: EmailWarmupService,
  ) {}

  private async assertDomainInProject(projectId: string, domainId: string) {
    const domain = await this.prisma.emailDomain.findFirst({
      where: { id: domainId, projectId },
      select: { id: true },
    });
    if (!domain) throw new NotFoundException('Email domain not found for this project');
  }

  @Get('reputation')
  @ApiOperation({ summary: 'Every domain reputation row + warmup state + recent abuse events' })
  async reputationOf(@Param('projectId') projectId: string) {
    const domains = await this.prisma.emailDomain.findMany({
      where: { projectId },
      select: { id: true, domain: true, status: true, reputation: true, warmup: true },
    });
    const abuseEvents = await this.prisma.emailAbuseEvent.findMany({
      where: { projectId },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    return { domains, abuseEvents };
  }

  @Post('reputation/domains/:domainId/warmup')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Start (or resume) the daily-limit warmup for a domain' })
  async startWarmup(
    @Param('projectId') projectId: string,
    @Param('domainId') domainId: string,
    @Body() body: { targetDailyLimit?: number },
  ) {
    await this.assertDomainInProject(projectId, domainId);
    await this.warmup.start(domainId, projectId, body.targetDailyLimit ?? 1000);
    return { started: true, domainId };
  }

  @Post('reputation/domains/:domainId/emergency-stop')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Toggle the domain kill switch (emergencyStop). Reversible.' })
  async emergencyStop(
    @Param('projectId') projectId: string,
    @Param('domainId') domainId: string,
    @Body() body: { enabled: boolean },
  ) {
    await this.assertDomainInProject(projectId, domainId);
    await this.reputation.emergencyStop(domainId, projectId, !!body.enabled);
    return { emergencyStop: !!body.enabled };
  }

  @Post('reputation/domains/:domainId/pause')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Toggle manual sending pause for a domain. Reversible.' })
  async pause(
    @Param('projectId') projectId: string,
    @Param('domainId') domainId: string,
    @Body() body: { paused: boolean },
  ) {
    await this.assertDomainInProject(projectId, domainId);
    await this.reputation.pause(domainId, projectId, !!body.paused);
    return { sendingPaused: !!body.paused };
  }

  @Get('ip-reputation')
  @ApiOperation({ summary: 'Latest outbound-IP blocklist samples (platform-wide, most recent first)' })
  async ipReputation(
    @Query('ip') ip?: string,
    @Query('listed') listed?: string,
    @Query('limit') limit?: string,
  ) {
    const take = Math.min(Number(limit ?? 100) || 100, 500);
    return this.prisma.emailIpReputation.findMany({
      where: {
        ...(ip ? { ipAddress: ip } : {}),
        ...(listed === 'true' || listed === 'false' ? { listed: listed === 'true' } : {}),
      },
      orderBy: { checkedAt: 'desc' },
      take,
    });
  }
}
