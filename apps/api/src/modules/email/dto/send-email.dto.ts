import {
  IsEmail,
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  IsArray,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

export type AttachmentEncoding = 'base64' | 'utf8' | 'binary';

/**
 * An outbound attachment.
 *
 * `content` is `contentEncoding`-encoded bytes (default base64), or omit it
 * and use `contentUrl` to attach a file the platform fetches at send time
 * (in-network http(s) — the worker runs on the app network). `contentId`
 * marks the attachment inline so an HTML body can reference it as
 * `<img src="cid:…">` — how invoice PDFs and logos ride the message.
 */
export class EmailAttachmentDto {
  @IsString()
  @MaxLength(255)
  filename!: string;

  /** Encoded file bytes (`contentEncoding`), when attaching inline bytes. */
  @IsOptional()
  @IsString()
  content?: string;

  /** How `content` is encoded. Defaults to base64. */
  @IsOptional()
  @IsIn(['base64', 'utf8', 'binary'])
  contentEncoding?: AttachmentEncoding;

  /** Attach by URL instead of bytes — fetched by the delivery worker. */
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

export class SendEmailDto {
  /** Sender address. Must be a verified sender identity or mailbox. */
  @IsOptional()
  @IsEmail()
  from?: string;

  /** SMTP password (if auth required — normally not needed with API keys) */
  @IsOptional()
  @IsString()
  smtpPassword?: string;

  /** API key ID (from email.apiKeys) for rate limit tracking */
  @IsOptional()
  @IsString()
  apiKeyId?: string;

  /** Recipient address */
  @IsEmail()
  to!: string;

  /** Subject line */
  @IsString()
  subject!: string;

  /** Plain-text body */
  @IsOptional()
  @IsString()
  text?: string;

  /** HTML body */
  @IsOptional()
  @IsString()
  html?: string;

  /** Reply-To address */
  @IsOptional()
  @IsEmail()
  replyTo?: string;

  /** Attachments (inline bytes via `content`, or by URL via `contentUrl`). */
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => EmailAttachmentDto)
  attachments?: EmailAttachmentDto[];
}
