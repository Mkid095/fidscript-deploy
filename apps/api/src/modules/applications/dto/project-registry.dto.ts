import { IsEnum, IsIn, IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { RegistryUpdatePolicy, RegistryConnectionState } from '@prisma/client';

/** Connect a registry account to a project, the two ways there are. */
export class ConnectRegistryDto {
  @ApiProperty({ enum: ['generate', 'connect'], description: 'generate — the platform makes the account; connect — the owner’s existing one' })
  @IsIn(['generate', 'connect'])
  mode: 'generate' | 'connect';

  @ApiProperty({ description: 'The account’s email: where notices go, and the seed of a generated username' })
  @IsString()
  @MaxLength(255)
  @Matches(/^[^@\s]+@[^@\s]+\.[^@\s]+$/, { message: 'email must be an email address' })
  email: string;

  @ApiPropertyOptional({ description: 'The existing account’s password (connect mode only). Never logged.' })
  @IsString()
  @IsOptional()
  password?: string;

  @ApiPropertyOptional({ description: 'The registry username, when it differs from the email’s mapping' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  name?: string;
}

/** The project chooses a package — the explicit act that makes it the project’s. */
export class AssignPackageDto {
  @ApiProperty({ description: 'The package name, e.g. @soostori/payments' })
  @IsString()
  @MaxLength(300)
  packageName: string;

  @ApiPropertyOptional({ description: 'The range the project wants, e.g. ^0.1.0. Absent: latest.' })
  @IsString()
  @IsOptional()
  @MaxLength(128)
  versionRange?: string;

  @ApiPropertyOptional({ description: 'Which connected account it was chosen from' })
  @IsString()
  @IsOptional()
  registryAccountId?: string;
}

/** The connection’s settings: what happens when a chosen package updates. */
export class ConnectionSettingsDto {
  @ApiPropertyOptional({ enum: RegistryUpdatePolicy, description: 'manual / notify / auto-compat' })
  @IsEnum(RegistryUpdatePolicy)
  @IsOptional()
  updatePolicy?: RegistryUpdatePolicy;

  @ApiPropertyOptional({ description: 'Where update notices are emailed. Empty: the account’s own address.' })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  notifyEmail?: string;
}

/** The states the screen keeps apart, named once. */
export const REGISTRY_CONNECTION_STATES: RegistryConnectionState[] = [
  'NOT_CONNECTED',
  'VERIFYING',
  'VERIFIED',
  'UNREACHABLE',
  'CATALOG_SYNCED',
  'DEGRADED',
  'DISCONNECTED',
];
