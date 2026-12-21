import {
  IsArray,
  IsDateString,
  IsEmail,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

/**
 * One imported message. The export endpoint emits exactly this shape, so a
 * file the platform wrote imports cleanly: round-trip is identity.
 *
 * The import is record-only — a row in the platform's message record, not a
 * mail that is sent: `in` rows land as RECEIVED, `out` rows as SENT.
 */
export class ImportMessageDto {
  @IsEmail()
  from!: string;

  @IsEmail()
  to!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  subject?: string;

  /** Plain-text body. */
  @IsOptional()
  @IsString()
  text?: string;

  /** HTML body. */
  @IsOptional()
  @IsString()
  html?: string;

  /** The direction as it came in the file. */
  @IsEnum(['in', 'out'])
  direction!: 'in' | 'out';

  /** When an inbound message was received. */
  @IsOptional()
  @IsDateString()
  receivedAt?: string;

  /** When an outbound message was sent. */
  @IsOptional()
  @IsDateString()
  sentAt?: string;
}

/**
 * The import document: the same envelope the export endpoint writes,
 * versioned so a future shape can evolve without breaking older files.
 */
export class ImportEmailMessagesDto {
  @IsInt()
  @IsOptional()
  version?: number;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ImportMessageDto)
  messages!: ImportMessageDto[];
}
