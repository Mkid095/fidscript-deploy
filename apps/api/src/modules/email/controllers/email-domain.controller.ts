import {
  Controller, Get, Post, Delete, Body, Param, UseGuards, UseInterceptors, UploadedFile,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { ApiKeyOrJwtGuard } from '@/modules/auth/guards/api-key-or-jwt.guard';
import { ProjectMemberGuard } from '@/modules/auth/guards/project-member.guard';
import { EmailDomainService } from '@/modules/email/services/domain.service';
import { EmailBrandIdentityService } from '@/modules/email/services/brand-identity.service';
import { CreateEmailDomainDto } from '@/modules/email/dto/create-email-domain.dto';

@ApiTags('email-domains')
@Controller('projects/:projectId/email/domains')
@UseGuards(ApiKeyOrJwtGuard, ProjectMemberGuard)
@ApiBearerAuth()
export class EmailDomainController {
  constructor(
    private domainService: EmailDomainService,
    private brandIdentity: EmailBrandIdentityService,
  ) {}

  @Post()
  @ApiOperation({ summary: 'Add an email domain' })
  createDomain(@Param('projectId') projectId: string, @Body() dto: CreateEmailDomainDto) {
    return this.domainService.createDomain(projectId, dto);
  }

  @Get()
  @ApiOperation({ summary: 'List email domains' })
  listDomains(@Param('projectId') projectId: string) {
    return this.domainService.listDomains(projectId);
  }

  @Get(':domainId')
  @ApiOperation({ summary: 'Get email domain' })
  getDomain(@Param('projectId') projectId: string, @Param('domainId') domainId: string) {
    return this.domainService.getDomain(projectId, domainId);
  }

  @Delete(':domainId')
  @ApiOperation({ summary: 'Delete email domain and all its mailboxes' })
  deleteDomain(@Param('projectId') projectId: string, @Param('domainId') domainId: string) {
    return this.domainService.deleteDomain(projectId, domainId);
  }

  @Post(':domainId/verify')
  @ApiOperation({ summary: 'Verify domain ownership and DNS records' })
  verifyDomain(@Param('projectId') projectId: string, @Param('domainId') domainId: string) {
    return this.domainService.verifyDomain(projectId, domainId);
  }

  @Post(':domainId/retry')
  @ApiOperation({ summary: 'Retry a FAILED or SUSPENDED domain (re-mints ownership token, resets to PENDING)' })
  retryDomain(@Param('projectId') projectId: string, @Param('domainId') domainId: string) {
    return this.domainService.retryDomain(projectId, domainId);
  }

  // ── Brand identity: the domain's face, separate from any mailbox's ──

  @Get(':domainId/brand')
  @ApiOperation({ summary: 'The DMARC policy and BIMI state, as the zone holds them' })
  brandState(@Param('projectId') projectId: string, @Param('domainId') domainId: string) {
    return this.brandIdentity.state(projectId, domainId);
  }

  @Post(':domainId/dmarc-policy')
  @ApiOperation({ summary: 'Set the DMARC enforcement level (none | quarantine | reject)' })
  setDmarcPolicy(
    @Param('projectId') projectId: string,
    @Param('domainId') domainId: string,
    @Body() body: { policy?: string },
  ) {
    return this.brandIdentity.setDmarcPolicy(projectId, domainId, body.policy as 'none' | 'quarantine' | 'reject');
  }

  @Post(':domainId/bimi/logo')
  @UseInterceptors(FileInterceptor('file'))
  @ApiOperation({ summary: "Publish the domain's BIMI logo and the record that points at it" })
  uploadBimiLogo(
    @Param('projectId') projectId: string,
    @Param('domainId') domainId: string,
    @UploadedFile() file: Express.Multer.File,
  ) {
    return this.brandIdentity.uploadLogo(projectId, domainId, file);
  }

  @Delete(':domainId/bimi/logo')
  @ApiOperation({ summary: "Remove the domain's BIMI logo and its record" })
  removeBimiLogo(@Param('projectId') projectId: string, @Param('domainId') domainId: string) {
    return this.brandIdentity.removeLogo(projectId, domainId);
  }
}
