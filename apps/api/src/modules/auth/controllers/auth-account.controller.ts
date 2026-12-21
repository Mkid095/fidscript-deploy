import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  UseGuards,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { JwtAuthGuard } from '@/modules/auth/jwt-auth.guard';
import { ApiKeyOrJwtGuard } from '@/modules/auth/guards/api-key-or-jwt.guard';
import { CurrentUser } from '@/modules/auth/current-user.decorator';
import { AuthService } from '@/modules/auth/services/auth.service';
import { UpdateProfileDto } from '@/modules/auth/dto/profile.dto';
import { CreateApiKeyDto } from '@/modules/auth/dto/api-key.dto';
import { SCOPE_ALLOWLIST, SCOPE_CATALOG } from '@/modules/auth/constants/scope-allowlist';

/**
 * The account: the profile, the sessions and the API keys.
 *
 * Separate from the sign-in routes, because changing an account and signing
 * into one are different things.
 */
@ApiTags('account')
@Controller('auth')
export class AuthAccountController {
  constructor(private readonly authService: AuthService) {}

  @Get('me')
  @UseGuards(ApiKeyOrJwtGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Get the current user profile — the signed-in session, or the account an API key acts as (a key sees its own profile, and only it).',
  })
  async me(@CurrentUser('userId') userId: string) {
    return this.authService.getProfile(userId);
  }

  @Patch('me')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update current user profile' })
  async updateProfile(
    @CurrentUser('userId') userId: string,
    @Body() dto: UpdateProfileDto,
  ) {
    return this.authService.updateProfile(userId, dto);
  }

  /**
   * POST /auth/onboarding/complete
   *
   * The person finished the first-time journey.
   */
  @Post('onboarding/complete')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Mark the first-time journey as done' })
  async completeOnboarding(@CurrentUser('userId') userId: string) {
    return this.authService.completeOnboarding(userId);
  }

  @Get('sessions')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List all active sessions' })
  async getSessions(@CurrentUser('userId') userId: string) {
    const sessions = await this.authService.getSessions(userId);
    return { sessions };
  }

  @Delete('sessions/:id')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Revoke a specific session' })
  async revokeSession(
    @CurrentUser('userId') userId: string,
    @Param('id') sessionId: string,
  ) {
    await this.authService.revokeSession(userId, sessionId);
    return { success: true };
  }

  /**
   * Every session except the one making this call. The old curl sessions of
   * an agent's work, the machine that was lost — one press, and the account
   * keeps only the session that pressed.
   */
  @Delete('sessions/others')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Revoke every session except this one' })
  async revokeOtherSessions(
    @CurrentUser() caller: { userId: string; sessionId?: string },
  ) {
    const result = await this.authService.revokeOtherSessions(
      caller.userId,
      caller.sessionId,
    );
    return { success: true, revoked: result.revoked };
  }

  @Delete('sessions')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Revoke all sessions' })
  async revokeAllSessions(@CurrentUser('userId') userId: string) {
    await this.authService.revokeAllSessions(userId);
    return { success: true };
  }

  /**
   * The scopes a token can be restricted to. Reference data, not an action:
   * both the dashboard's token picker and the CLI's `--scope` help read it.
   */
  @Get('scope-catalogue')
  @UseGuards(ApiKeyOrJwtGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Every scope the platform knows, with its group and one-line meaning — for token pickers and the CLI',
  })
  scopeCatalogue() {
    return { scopes: [...SCOPE_ALLOWLIST], catalog: SCOPE_CATALOG };
  }

  @Get('api-keys')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List all API keys' })
  async getApiKeys(@CurrentUser('userId') userId: string) {
    const apiKeys = await this.authService.getApiKeys(userId);
    return { apiKeys };
  }

  @Post('api-keys')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Create a new API key' })
  async createApiKey(
    @CurrentUser('userId') userId: string,
    @Body() dto: CreateApiKeyDto,
  ) {
    return this.authService.createApiKey(userId, dto);
  }

  @Delete('api-keys/:id')
  @UseGuards(ApiKeyOrJwtGuard)
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'Revoke an API key — the session revokes any of the account\'s keys, and an account key (fsk_) can revoke itself, which is how a CLI that minted the key at a device login lets it go.',
  })
  async revokeApiKey(
    @CurrentUser('userId') userId: string,
    @Param('id') keyId: string,
  ) {
    await this.authService.revokeApiKey(userId, keyId);
    return { success: true };
  }
}
