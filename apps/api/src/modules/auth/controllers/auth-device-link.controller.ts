import {
  Controller,
  Get,
  Post,
  Body,
  Query,
  UseGuards,
  Req,
  HttpCode,
  HttpStatus,
  BadRequestException,
} from '@nestjs/common';
import type { Request } from 'express';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { JwtAuthGuard } from '@/modules/auth/jwt-auth.guard';
import { CurrentUser, AuthUser } from '@/modules/auth/current-user.decorator';
import { Public } from '@/modules/auth/decorators/public.decorator';
import { AuthDeviceLinkService } from '@/modules/auth/services/auth-device-link.service';
import {
  ApproveDeviceLinkDto,
  CreateDeviceCodeDto,
  CreateDeviceLinkDto,
  DenyDeviceLinkDto,
} from '@/modules/auth/dto/device-link.dto';

/**
 * The device link — the way a terminal gets a key without typing one.
 *
 * Two faces, two guards:
 *
 *  - the *terminal*, which has no credentials yet:
 *      `POST /auth/device-code` opens a code (the Vercel-style face: no
 *      API URL, no email — the account is who signs in on the other side),
 *      and `GET /auth/device-link/poll?code=` waits for the delivery.
 *      Both are public — the code is the credential, ten minutes at most,
 *      one delivery.
 *
 *      `POST /auth/device-link` opens a link (the dashboard face: bound to
 *      an email the operator named), and `GET /auth/device-link/poll?key=`
 *      is its poll. Also public.
 *
 *  - the *person*, signed in to the dashboard: `GET status` reads what is
 *    waiting (by code or by key), and `POST approve` / `POST deny` are the
 *    acts — the approval mints a revocable key and chooses its permission
 *    (all of it, or a set of scopes); the denial spends the code so the
 *    terminal's next poll says "no".
 */
@ApiTags('device-link')
@Controller('auth')
export class AuthDeviceLinkController {
  constructor(private readonly links: AuthDeviceLinkService) {}

  // ── The terminal: no credentials ─────────────────────────────────────

  @Post('device-link')
  @Public()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Open a device link for a machine (the dashboard face: bound to an email).',
  })
  create(@Body() dto: CreateDeviceLinkDto, @Req() req: Request) {
    return this.links.create(dto.email, req.ip);
  }

  @Post('device-code')
  @Public()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Open a device code — the Vercel-style face: no API URL, no email. The account is who signs in on the approval screen.',
  })
  createCode(@Body() dto: CreateDeviceCodeDto, @Req() req: Request) {
    return this.links.createCode(dto.deviceInfo, req.ip);
  }

  @Get('device-link/poll')
  @Public()
  @ApiOperation({
    summary:
      'The waiting terminal asks for its key — by ?code= (the code face) or ?key= (the link face). Pending until a person approves; the key is delivered once.',
  })
  poll(@Query('code') code: string, @Query('key') key: string, @Req() req: Request) {
    if (code) return this.links.pollByCode(code, req.ip);
    if (key) return this.links.poll(key, req.ip);
    throw new BadRequestException('A device code or link key is required.');
  }

  // ── The person: signed in ────────────────────────────────────────────

  @Get('device-link/status')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'What is waiting — read by ?code= (the code screen) or ?key= (the link screen).',
  })
  status(@Query('code') code: string, @Query('key') key: string) {
    if (code) return this.links.statusByCode(code);
    if (key) return this.links.status(key);
    throw new BadRequestException('A device code or link key is required.');
  }

  @Post('device-link/approve')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Approve the waiting terminal, by code (the code face) or key (the dashboard face): sign in, choose the permission, the key is minted and delivered.',
  })
  approve(@Body() dto: ApproveDeviceLinkDto, @CurrentUser() user: AuthUser) {
    const id = dto.code ?? dto.key;
    if (!id) throw new BadRequestException('A device code or link key is required.');
    return this.links.approve(id, { id: user.userId, email: user.email }, {
      scopes: dto.scopes,
      expiresDays: dto.expiresDays,
    });
  }

  @Post('device-link/deny')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: "The person's 'no': spend the code so the terminal's next poll says access_denied.",
  })
  deny(@Body() dto: DenyDeviceLinkDto, @CurrentUser() user: AuthUser) {
    const id = dto.code ?? dto.key;
    if (!id) throw new BadRequestException('A device code or link key is required.');
    return this.links.deny(id, { id: user.userId, email: user.email });
  }
}
