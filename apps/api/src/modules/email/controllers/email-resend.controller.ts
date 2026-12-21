/**
 * The Resend-shaped send route — `POST /projects/:projectId/email/emails`.
 *
 * A transactional mail-service endpoint: the caller authenticates with a
 * dedicated email sending key (ek_), a project key (fpk_) or a session, and
 * sends fully custom HTML/CSS mail from the project's own domain — no
 * webmail involved. One call reaches many recipients (to + cc + bcc), each
 * of which flows through the platform's own single-recipient pipeline
 * (rate limits, sender identity, reputation, suppression, queue, worker),
 * so nothing about delivery is bypassed.
 *
 * The response is Resend-shaped so an integration written against Resend
 * points here by swapping the base URL and the key. The idempotency key
 * carries over from the plain send route: a retried call with the same
 * key returns the original result.
 */
import {
  Controller, Post, Body, Param, Req, UseGuards, HttpCode, HttpStatus, ForbiddenException, Headers,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { Request } from 'express';
import { ApiKeyOrJwtGuard } from '@/modules/auth/guards/api-key-or-jwt.guard';
import { assertEmailKeyAccess } from '@/modules/email/guards/email-key-access';
import { ScopeGuard } from '@/modules/auth/guards/scope-guard';
import { RequireScope } from '@/modules/auth/decorators/require-scope.decorator';
import { ProjectMemberGuard } from '@/modules/auth/guards/project-member.guard';
import { EmailMessageService } from '@/modules/email/services/message.service';
import { EmailIdempotencyService } from '@/modules/email/services/idempotency.service';
import { ResendEmailDto } from '@/modules/email/dto/resend-email.dto';
import { SendEmailDto } from '@/modules/email/dto/send-email.dto';

@ApiTags('email-resend')
@Controller('projects/:projectId/email')
@UseGuards(ApiKeyOrJwtGuard, ScopeGuard, ProjectMemberGuard)
@ApiBearerAuth()
export class EmailResendController {
  constructor(
    private messageService: EmailMessageService,
    private idempotency: EmailIdempotencyService,
  ) {}

  @Post('emails')
  @HttpCode(HttpStatus.OK)
  @RequireScope('email:send')
  @ApiOperation({
    summary:
      'Send transactional email, Resend-shaped: an array of recipients ' +
      '(to/cc/bcc), HTML/CSS bodies, per-domain From. Queued, delivered async.',
  })
  async sendEmails(
    @Req() req: Request,
    @Param('projectId') projectId: string,
    @Body() dto: ResendEmailDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    this.assertCanAccessProject(req, projectId);

    // Every authenticated caller sends under an API-key row — the ek_
    // key itself, or its id when the caller is the dashboard — so the
    // daily/monthly quota is accounted to a real key.
    const user = req.user as
      | { isApiKey?: boolean; keyId?: string; keyType?: string }
      | undefined;
    const apiKeyId = user?.isApiKey ? user.keyId : undefined;

    // The unique destination set: Recipients of to, cc and bcc,
    // each delivered as its own message.
    const recipients = [
      ...new Set([...(dto.to ?? []), ...(dto.cc ?? []), ...(dto.bcc ?? [])].map((r) => r.toLowerCase())),
    ];
    if (recipients.length > 1000) {
      throw new ForbiddenException('At most 1000 recipients per call');
    }

    const payload = {
      to: dto.to,
      cc: dto.cc,
      bcc: dto.bcc,
      from: dto.from,
      reply_to: dto.reply_to,
      subject: dto.subject,
      attachments: dto.attachments?.map((a) => ({
        filename: a.filename,
        contentUrl: a.contentUrl,
        contentEncoding: a.contentEncoding,
        contentType: a.contentType,
        contentId: a.contentId,
      })),
    };

    if (idempotencyKey) {
      const { action, token, cachedResponse } = await this.idempotency.checkOrWait(
        projectId, idempotencyKey, payload,
      );
      if (action === 'cached' && cachedResponse) return cachedResponse.body;
      try {
        const result = await this.deliverAll(projectId, recipients, dto, apiKeyId);
        await this.idempotency.complete(projectId, idempotencyKey, token, 200, result);
        return result;
      } catch (err) {
        await this.idempotency.fail(
          projectId, idempotencyKey, token,
          (err as { status?: number }).status ?? 500,
          (err as Error).message,
        );
        throw err;
      }
    }

    return this.deliverAll(projectId, recipients, dto, apiKeyId);
  }

  private async deliverAll(
    projectId: string,
    recipients: string[],
    dto: ResendEmailDto,
    apiKeyId?: string,
  ) {
    const data: Array<{
      id: string;
      to: string;
      from?: string;
      subject: string;
      queuedAt: string;
    }> = [];
    const rejected: Array<{ to: string; reason: string }> = [];

    for (const to of recipients) {
      const sendDto = Object.assign(new SendEmailDto(), {
        to,
        from: dto.from,
        subject: dto.subject,
        text: dto.text,
        html: dto.html,
        replyTo: dto.reply_to,
        attachments: dto.attachments,
        apiKeyId,
      });
      try {
        const result = await this.messageService.sendEmail(projectId, sendDto);
        data.push({
          id: result.messageId,
          to,
          from: dto.from,
          subject: dto.subject,
          queuedAt: new Date().toISOString(),
            });
      } catch (err) {
        rejected.push({ to, reason: (err as Error).message });
      }
    }

    return {
      data,
      ...(rejected.length ? { rejected } : {}),
    };
  }

  private assertCanAccessProject(req: Request, projectId: string): void {
    assertEmailKeyAccess(req, projectId);
  }
}
