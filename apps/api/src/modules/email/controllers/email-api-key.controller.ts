import { Controller, Get, Post, Delete, Body, Param, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { JwtAuthGuard } from '@/modules/auth/jwt-auth.guard';
import { ApiKeyOrJwtGuard } from '@/modules/auth/guards/api-key-or-jwt.guard';
import { ProjectMemberGuard } from '@/modules/auth/guards/project-member.guard';
import { EmailApiKeyService } from '@/modules/email/services/api-key.service';
import { CreateEmailApiKeyDto } from '@/modules/email/dto/create-email-api-key.dto';

@ApiTags('email-api-keys')
@Controller('projects/:projectId/email/api-keys')
@UseGuards(ApiKeyOrJwtGuard, ProjectMemberGuard)
@ApiBearerAuth()
export class EmailApiKeyController {
  constructor(private apiKeyService: EmailApiKeyService) {}

  @Post()
  @ApiOperation({ summary: 'Create an API key (key shown only once)' })
  createEmailApiKey(@Param('projectId') projectId: string, @Body() dto: CreateEmailApiKeyDto) {
    return this.apiKeyService.createEmailApiKey(projectId, dto);
  }

  @Get()
  @ApiOperation({ summary: 'List API keys (without secrets)' })
  listEmailApiKeys(@Param('projectId') projectId: string) {
    return this.apiKeyService.listEmailApiKeys(projectId);
  }

  /**
   * The platform's own default key, read back in the clear.
   *
   * This is the seam the install/setup system uses: the key the project's
   * app sends its codes with is something the platform hands over, not a
   * show-once secret a person has to go find. `null` when the project has
   * not linked its domain yet — its sends ride on the company sender until
   * then.
   */
  @Get('default')
  @ApiOperation({ summary: 'The project default sending key (decrypted), or null when not yet provisioned' })
  getDefaultKey(@Param('projectId') projectId: string) {
    return this.apiKeyService.getDefaultKey(projectId);
  }

  @Delete(':apiKeyId')
  @ApiOperation({ summary: 'Delete API key' })
  deleteEmailApiKey(@Param('projectId') projectId: string, @Param('apiKeyId') apiKeyId: string) {
    return this.apiKeyService.deleteEmailApiKey(projectId, apiKeyId);
  }
}
