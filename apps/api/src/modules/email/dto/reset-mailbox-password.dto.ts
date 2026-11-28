import { IsString, IsOptional, MaxLength, MinLength } from 'class-validator';

/**
 * Replace a mailbox's password.
 *
 * The person may bring the new password — it is set on the mail provider,
 * and the provider is asked to confirm it signs in before the answer says
 * so. Omitted (or too short) and the platform generates one instead,
 * returned exactly once. Either way the mailbox's credential is what the
 * person just set; the platform keeps no readable copy of it.
 */
export class ResetMailboxPasswordDto {
  @IsOptional()
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  password?: string;
}
