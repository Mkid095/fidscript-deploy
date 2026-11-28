import { IsString, IsOptional, IsNumber, IsBoolean, MaxLength, MinLength } from 'class-validator';

export class CreateMailboxDto {
  /** Domain name this mailbox belongs to, e.g. "example.com" */
  @IsString()
  domain!: string;

  /** Local part of the address, e.g. "john" (becomes john@example.com) */
  @IsString()
  localPart!: string;

  /**
   * The mailbox password, when the person brings one — the credential the
   * mailbox signs in with, hashed on the mail server, never kept in plain
   * form by the platform. Absent (or under 8 characters) and the platform
   * generates one instead, shown exactly once in the response.
   */
  @IsOptional()
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  password?: string;

  /** Display name — the account holder, "First Last". */
  @IsOptional()
  @IsString()
  name?: string;

  /** First name of the account holder. */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  firstName?: string;

  /** Last name of the account holder. */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  lastName?: string;

  /**
   * The personal / recovery email of the account holder — where the
   * onboarding email goes. It is not the mailbox address, and it is not
   * a credential.
   */
  @IsOptional()
  @IsString()
  @MaxLength(255)
  personalEmail?: string;

  /** Send the account setup instructions to the personal email. */
  @IsOptional()
  @IsBoolean()
  sendOnboarding?: boolean;

  /** Quota in MB (default 1024) */
  @IsOptional()
  @IsNumber()
  quotaMb?: number;
}
