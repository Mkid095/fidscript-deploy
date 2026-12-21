import {
  IsArray,
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

/**
 * A Resend-shaped attachment: inline base64 bytes (`content`) or a URL the
 * delivery worker fetches (`contentUrl` — in-network http/https). When both
 * are set, `content` wins. `contentId` marks it inline so the HTML body can
 * reference it via `<img src="cid:<contentId>">`.
 */
export class ResendEmailAttachmentDto {
  @IsString()
  @MaxLength(255)
  filename!: string;

  /** Base64-encoded file bytes. */
  @IsOptional()
  @IsString()
  content?: string;

  /** How `content` is encoded. Defaults to base64. */
  @IsOptional()
  @IsIn(['base64', 'utf8', 'binary'])
  contentEncoding?: 'base64' | 'utf8' | 'binary';

  /** Attach by URL instead of bytes. */
  @IsOptional()
  @IsString()
  contentUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  contentType?: string;

  /** Present → inline; reference it in the HTML body as `cid:<contentId>`. */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  contentId?: string;
}

/**
 * The Resend-shaped send body: `POST /projects/:id/email/emails`.
 *
 * Field names match Resend's API (`reply_to`, snake-case) so an integration
 * written against Resend can point at this platform by swapping the base
 * URL and the key. `to`, `cc` and `bcc` are arrays — the platform's own
 * single-recipient pipeline fans out per unique recipient, so one call
 * reaches everyone.
 */
export class ResendEmailDto {
  /** Recipient addresses. */
  @IsArray()
  @IsEmail({}, { each: true })
  to!: string[];

  /** CC addresses, when any. */
  @IsOptional()
  @ValidateIf((o) => Array.isArray(o.cc))
  @IsEmail({}, { each: true })
  cc?: string[];

  /** BCC addresses, when any. */
  @IsOptional()
  @ValidateIf((o) => Array.isArray(o.bcc))
  @IsEmail({}, { each: true })
  bcc?: string[];

  /** Sender address. Must be a verified sender identity on an ACTIVE domain. */
  @IsOptional()
  @IsEmail()
  from?: string;

  /** Reply-To address (Resend's snake_case name). */
  @IsOptional()
  @IsEmail()
  reply_to?: string;

  /** Subject line. */
  @IsString()
  @MaxLength(998)
  subject!: string;

  /** HTML body. Inline styles only — the platform does not rewrite markup. */
  @IsOptional()
  @IsString()
  html?: string;

  /** Plain-text alternative. */
  @IsOptional()
  @IsString()
  text?: string;

  /**
   * Attachments — inline bytes (`content`, base64 by default) or a URL the
   * delivery worker fetches (`contentUrl`). `contentId` marks an attachment
   * inline; reference it from the HTML body as `<img src="cid:<contentId>">`.
   * The platform adds `attachment; filename=…` so recipients save files.
   */
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ResendEmailAttachmentDto)
  attachments?: ResendEmailAttachmentDto[];
}

