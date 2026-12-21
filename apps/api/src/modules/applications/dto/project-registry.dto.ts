import { IsEnum, IsIn, IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { RegistryUpdatePolicy, RegistryConnectionState } from '@prisma/client';

/**
 * Connect a registry account to a project, the two ways there are.
 *
 * The registry is a username-and-password world: the account's identity
 * is its *name*, and the email is a recipient for update notices, not a
 * credential. So the two fields are independent — the name is what the
 * registry signs in, and the email (when given) is where notices go.
 */
export class ConnectRegistryDto {
  @ApiProperty({ enum: ['generate', 'connect'], description: 'generate — the platform makes the account; connect — the owner’s existing one' })
  @IsIn(['generate', 'connect'])
  mode: 'generate' | 'connect';

  @ApiPropertyOptional({
    description:
      'The registry username — what the registry signs in with. When it is omitted, the email’s mapping (the @ read as a dot) is used.',
  })
  @IsString()
  @IsOptional()
  @MaxLength(255)
  name?: string;

  @ApiPropertyOptional({
    description:
      'The account’s email — where update notices go. Never the credential: the registry signs in on the username, and notices fall back to the connection’s own recipient when it is empty.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  @Matches(/^[^@\s]+@[^@\s]+\.[^@\s]+$/, { message: 'email must be an email address' })
  email?: string;

  @ApiPropertyOptional({ description: 'The existing account’s password (connect mode only). Never logged.' })
  @IsString()
  @IsOptional()
  password?: string;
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
