import { IsString, IsOptional, IsArray, IsEmail, IsInt, Min, Max, IsObject } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/** The link a terminal is waiting on. The email is whose machine it is. */
export class CreateDeviceLinkDto {
  @ApiProperty({ example: 'kennedy@example.com' })
  @IsEmail()
  email: string;
}

/**
 * The code — the terminal's face of the same request. It names nothing:
 * no API URL, no email. The device's own account of itself is what the
 * approval screen shows back to the person, so the terminal sends what it
 * knows about itself, and the platform fills in the rest (the IP is the
 * server's read, not the client's claim).
 */
export class CreateDeviceCodeDto {
  @ApiPropertyOptional({
    description: 'The device: os, arch, hostname, CLI version — what the screen shows back.',
    example: { os: 'linux', arch: 'x64', hostname: 'kennedy-Aspire-V3-371', cliVersion: '1.4.0' },
  })
  @IsObject()
  @IsOptional()
  deviceInfo?: Record<string, unknown>;
}

export class ApproveDeviceLinkDto {
  @ApiPropertyOptional({
    description: 'The device code the terminal showed (XXYY-ZZZZ), or its flat form.',
    example: 'ABCD-EFGH',
  })
  @IsString()
  @IsOptional()
  code?: string;

  @ApiPropertyOptional({
    description: 'The dashboard face: the link key (flk_…) the approval screen is addressed by.',
    example: 'flk_9dK…',
  })
  @IsString()
  @IsOptional()
  key?: string;

  @ApiPropertyOptional({
    description: 'The scopes the waiting terminal is granted. Empty or omitted = all of it.',
  })
  @IsArray()
  @IsOptional()
  scopes?: string[];

  @ApiPropertyOptional({
    description: 'How long the minted key lives, in days. Omit for no expiry.',
  })
  @IsInt()
  @Min(1)
  @Max(3650)
  @IsOptional()
  expiresDays?: number;
}

/** The person's "no" — spends the code so the terminal's next poll says access_denied. */
export class DenyDeviceLinkDto {
  @ApiPropertyOptional({ example: 'ABCD-EFGH' })
  @IsString()
  @IsOptional()
  code?: string;

  @ApiPropertyOptional({ example: 'flk_9dK…' })
  @IsString()
  @IsOptional()
  key?: string;
}
