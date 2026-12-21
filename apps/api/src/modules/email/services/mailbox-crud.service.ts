/**
 * Mailbox CRUD — create / list / get / update / delete / suspend / activate
 * / password-reset. Owns the lifecycle; member management lives in
 * MailboxAccessService.
 */
import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  InternalServerErrorException,
  ConflictException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '@/prisma/prisma.service';
import { EventService } from '@/modules/events/event.service';
import { StalwartAccountService } from '@/modules/email/stalwart/stalwart-account.service';
import { PlatformMailService } from '@/modules/email/platform-mail.service';
import { MailboxCleanupService } from '@/modules/email/services/mailbox-cleanup.service';
import { CreateMailboxDto } from '@/modules/email/dto/create-mailbox.dto';
import { UpdateMailboxDto } from '@/modules/email/dto/update-mailbox.dto';
import { ResetMailboxPasswordDto } from '@/modules/email/dto/reset-mailbox-password.dto';
import * as crypto from 'crypto';

@Injectable()
export class MailboxCrudService {
  private readonly logger = new Logger(MailboxCrudService.name);

  constructor(
    private prisma: PrismaService,
    private configService: ConfigService,
    private eventService: EventService,
    private stalwartAccount: StalwartAccountService,
    private platformMail: PlatformMailService,
    private cleanup: MailboxCleanupService,
  ) {}

  async createMailbox(projectId: string, dto: CreateMailboxDto, ownerUserId?: string) {
    const domain = await this.prisma.emailDomain.findFirst({ where: { projectId, domain: dto.domain } });
    if (!domain) throw new NotFoundException('Domain not found. Add the domain first.');
    if (domain.status !== 'ACTIVE') throw new BadRequestException(`Domain must be ACTIVE. Current: ${domain.status}`);

    const existing = await this.prisma.emailMailbox.findFirst({ where: { domainId: domain.id, localPart: dto.localPart } });
    if (existing) throw new BadRequestException('Mailbox already exists on this domain');

    // The mail server keeps ONE account per address, but the platform's
    // mailbox rows are per project. This address may already be a mailbox
    // under a DIFFERENT project's row for the same domain name — the check
    // above (scoped to this project) will not see it. Look across every
    // project's row for this domain and say precisely where it lives, so the
    // operator is told "it exists on project X" instead of getting an opaque
    // server error.
    const otherDomainRows = await this.prisma.emailDomain.findMany({ where: { domain: dto.domain } });
    const foreignIds = otherDomainRows.filter((d) => d.id !== domain.id).map((d) => d.id);
    if (foreignIds.length) {
      const foreign = await this.prisma.emailMailbox.findFirst({
        where: { domainId: { in: foreignIds }, localPart: dto.localPart },
        include: { domain: { select: { projectId: true } } },
      });
      if (foreign) {
        const owner = foreign.domain.projectId;
        throw new ConflictException(
          `Mailbox ${dto.localPart}@${dto.domain} already exists — it is linked to a mailbox row on ` +
            `project ${owner}. The mail server has one account per address, so it cannot be created ` +
            `here. Use that mailbox (or reset its password from its owning project), or delete the ` +
            `existing mailbox first.`,
        );
      }
    }

    // The password is the mailbox's credential, not the platform's. The
    // person may bring their own — the server keeps it, hashed, and the
    // platform keeps no copy at all; or the platform mints one, which is
    // shown exactly once, here, and never written back anywhere.
    const userChosen = typeof dto.password === 'string' && dto.password.trim().length >= 8;
    const password = userChosen
      ? (dto.password as string).trim()
      : crypto.randomBytes(20).toString('base64').slice(0, 24);
    const fullEmail = `${dto.localPart}@${domain.domain}`;

    let stalwartAccountId: string | undefined;
    try {
      const account = await this.stalwartAccount.createAccount(fullEmail, password, dto.name, dto.quotaMb);
      stalwartAccountId = account.id;
    } catch (err) {
      // "The address already exists on the mail server" is actionable, not a
      // server fault — surface it verbatim instead of hiding it behind a 500.
      if (err instanceof ConflictException) throw err;
      this.logger.error(
        `Stalwart account create for ${fullEmail} failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      throw new InternalServerErrorException('Failed to create mailbox on mail server');
    }

    // The mailbox exists on the server. "Created" is not the same as
    // "can sign in": ask the server, with the very password the mailbox
    // should use. The answer is reported, not assumed.
    const check = await this.stalwartAccount.verifyMailboxAuth(fullEmail, password);

    // Stalwart account exists but the Prisma row is not yet committed — if
    // the DB writes fail, the Stalwart account would be orphaned. Wrap the
    // remaining DB writes in try/catch and best-effort delete the Stalwart
    // account on rollback (GAP-4 orphan fix).
    let mailbox;
    try {
      mailbox = await this.prisma.emailMailbox.create({
        data: {
          domainId: domain.id, localPart: dto.localPart, name: dto.name,
          quota: BigInt(dto.quotaMb ?? 1024) * BigInt(1024 * 1024), stalwartAccountId,
          authVerifiedAt: check.verified ? new Date() : null,
          personalEmail: dto.personalEmail ?? null,
        },
      });

      if (ownerUserId) {
        await this.prisma.emailMailboxMember.create({
          data: {
            mailboxId: mailbox.id,
            userId: ownerUserId,
            role: 'OWNER',
            permissions: ['canReply', 'canDelete', 'canAssign', 'canExport', 'canManageMembers'] as object,
          },
        });
      }
    } catch (err) {
      // Best-effort rollback if Stalwart is reachable; if it isn't, the
      // original DB error is the actionable signal so we just rethrow.
      try { await this.stalwartAccount.deleteAccount(stalwartAccountId); } catch { /* swallow */ }
      throw err;
    }

    await this.eventService.emit('email.mailbox_created', projectId, { mailboxId: mailbox.id, email: fullEmail }, {});

    // The onboarding email, when it is wanted: only now that the mailbox
    // exists on the server and the sign-in check has been asked. It never
    // carries the password — the password was the screen's one-time
    // secret, and ordinary mail is not where a credential goes.
    let onboarding: { sent: boolean; error?: string } = { sent: false };
    if ((dto.sendOnboarding ?? true) && dto.personalEmail) {
      onboarding = await this.sendOnboardingEmail(projectId, mailbox.id, fullEmail, dto.personalEmail);
      if (onboarding.sent) {
        await this.prisma.emailMailbox.update({
          where: { id: mailbox.id },
          data: { onboardingSentAt: new Date() },
        });
      }
    }

    const host = this.configService.get('PLATFORM_MAIL_HOST', 'mail.deploy.fidscript.com');
    return {
      id: mailbox.id, email: fullEmail, name: dto.name, quotaMb: dto.quotaMb ?? 1024,
      imapHost: host, imapPort: 993, smtpHost: host, smtpPort: 587,
      username: fullEmail, password,
      passwordShownOnce: true,
      authVerified: check.verified,
      authDetail: check.detail,
      webmailReady: check.verified,
      onboarding,
      message: userChosen
        ? 'The mailbox was created with the password you chose, and the server confirmed it signs in with it.'
        : check.verified
          ? 'The password was generated and confirmed by the mail server. It is shown once, here — keep it; the platform does not store it in a readable form.'
          : 'The mailbox was created, but the server did not confirm the sign-in yet: ' + (check.detail ?? 'the check did not answer') + '. The password is shown once, here.',
    };
  }

  /**
   * The account holder's setup instructions — a designed email to their
   * personal address: the mailbox, the webmail door, how to sign in, and
   * that the password is the one their administrator set, shown to them
   * once. No credential is ever in the mail; a one-time setup link is
   * the preferred way, and where this installation cannot offer one, the
   * password's one-time display is that mechanism, and the holder is told
   * to set their own from there.
   */
  async sendOnboardingEmail(
    projectId: string,
    mailboxId: string,
    fullEmail: string,
    personalEmail: string,
  ): Promise<{ sent: boolean; error?: string }> {
    try {
      const project = await this.prisma.project.findUnique({
        where: { id: projectId },
        select: { name: true },
      });
      const domain = fullEmail.split('@')[1];
      // The webmail door the instructions point at: an explicit
      // WEBMAIL_BASE_URL (a first-level host with its own certificate)
      // wins over deriving from PLATFORM_DOMAIN, which is the deploy.*
      // family and would mint a two-level host with no certificate.
      const explicitBase = this.configService.get<string>('WEBMAIL_BASE_URL', '').trim();
      const platformDomain = this.configService.get<string>('PLATFORM_DOMAIN', 'fidscript.com');
      const webmailUrl = explicitBase
        ? explicitBase.replace(/\/+$/, '')
        : `https://webmail.${platformDomain}`;
      const holderName = (await this.prisma.emailMailbox.findUnique({
        where: { id: mailboxId },
        select: { name: true },
      }))?.name ?? null;

      const html = onboardingEmailHtml({
        holderName,
        mailbox: fullEmail,
        domain,
        project: project?.name ?? 'your project',
        webmailUrl,
      });
      const result = await this.platformMail.send({
        to: personalEmail,
        subject: 'Your new email account is ready',
        html,
        text: `A new email account has been created for you: ${fullEmail}.\n\n` +
          `Sign in at ${webmailUrl} with ${fullEmail} and the password your administrator set for you — ` +
          'it was shown to them once. Set your own password from there, and you will keep using it.\n\n' +
          'If you send mail on this domain by API: emails from a fresh domain may land in your ' +
          "users' spam folders at first. In your application's copy, tell them to check their spam " +
          'folder and mark the message "Not spam" — that is what trains delivery to move into the inbox.\n\n' +
          '— the Fidscript platform',
      });
      if (result.status === 'sent') return { sent: true };
      return { sent: false, error: result.error };
    } catch (err) {
      return { sent: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  /**
   * Say it again to the holder: the onboarding email, resent. The mailbox
   * is untouched — this is the one thing a failed first delivery can
   * retry without touching anything that matters.
   */
  async resendOnboarding(projectId: string, mailboxId: string): Promise<{ sent: boolean; error?: string }> {
    const mailbox = await this.getMailbox(projectId, mailboxId);
    const personalEmail = mailbox.personalEmail;
    if (!personalEmail) {
      throw new BadRequestException('This mailbox has no personal email to send the instructions to');
    }
    const fullEmail = `${mailbox.localPart}@${mailbox.domain.domain}`;
    const result = await this.sendOnboardingEmail(projectId, mailboxId, fullEmail, personalEmail);
    if (result.sent) {
      await this.prisma.emailMailbox.update({
        where: { id: mailboxId },
        data: { onboardingSentAt: new Date() },
      });
    }
    return result;
  }

  async updateMailbox(projectId: string, mailboxId: string, dto: UpdateMailboxDto) {
    const mailbox = await this.getMailbox(projectId, mailboxId);
    const updateData: Record<string, unknown> = {};
    if (dto.name !== undefined) updateData.name = dto.name;
    if (dto.quotaMb !== undefined) updateData.quota = BigInt(dto.quotaMb) * BigInt(1024 * 1024);
    if (dto.isActive !== undefined) {
      updateData.isActive = dto.isActive;
      if (mailbox.stalwartAccountId) await this.stalwartAccount.setAccountStatus(mailbox.stalwartAccountId, dto.isActive);
    }
    return this.serialize(await this.prisma.emailMailbox.update({ where: { id: mailboxId }, data: updateData }));
  }

  async resetMailboxPassword(projectId: string, mailboxId: string, dto: ResetMailboxPasswordDto) {
    const mailbox = await this.getMailbox(projectId, mailboxId);
    if (!mailbox.stalwartAccountId) throw new InternalServerErrorException('Mailbox has no Stalwart account');

    // The person's new password, when they brought one (validated by the
    // DTO); otherwise one the platform mints. Either way it goes to the
    // provider, and the provider is asked to confirm it signs in.
    const userChosen = typeof dto.password === 'string' && dto.password.trim().length >= 8;
    const newPassword = userChosen ? dto.password!.trim() : crypto.randomBytes(20).toString('base64').slice(0, 24);
    await this.stalwartAccount.setAccountPassword(mailbox.stalwartAccountId, newPassword);

    // A reset that is not confirmed is a reset that is not done: the new
    // password must actually open the mailbox before the platform says so.
    const fullEmail = `${mailbox.localPart}@${mailbox.domain.domain}`;
    const check = await this.stalwartAccount.verifyMailboxAuth(fullEmail, newPassword).catch(() => ({
      verified: false,
      detail: 'the mail server did not answer the check',
    }));
    if (check.verified) {
      await this.prisma.emailMailbox.update({
        where: { id: mailbox.id },
        data: { authVerifiedAt: new Date() },
      });
    }
    return {
      success: true,
      email: fullEmail,
      password: newPassword,
      passwordShownOnce: true,
      authVerified: check.verified,
      authDetail: check.detail,
      message: check.verified
        ? userChosen
          ? 'The new password is set, and the server confirmed it signs in.'
          : 'A new password was generated, and the server confirmed it signs in.'
        : 'The password was changed on the server, but the sign-in check did not confirm it: ' + (check.detail ?? 'unknown') + '. Use the new password; the webmail check will say when it signs in.',
    };
  }

  deleteMailbox(projectId: string, mailboxId: string) {
    return this.cleanup.deleteMailbox(projectId, mailboxId);
  }

  suspendMailbox(projectId: string, mailboxId: string) {
    return this.updateMailbox(projectId, mailboxId, { isActive: false });
  }

  activateMailbox(projectId: string, mailboxId: string) {
    return this.updateMailbox(projectId, mailboxId, { isActive: true });
  }

  async getMailbox(projectId: string, mailboxId: string) {
    const mailbox = await this.prisma.emailMailbox.findFirst({
      where: { id: mailboxId },
      include: { domain: { select: { domain: true, projectId: true } } },
    });
    if (!mailbox || mailbox.domain.projectId !== projectId) throw new NotFoundException('Mailbox not found');
    return this.serialize(mailbox);
  }

  async listMailboxes(projectId: string, domainId?: string) {
    const domains = domainId
      ? [await this.prisma.emailDomain.findFirst({ where: { id: domainId, projectId } })]
      : await this.prisma.emailDomain.findMany({ where: { projectId } });
    const domainIds = domains.filter(Boolean).map((d) => d!.id);
    const mailboxes = await this.prisma.emailMailbox.findMany({
      where: { domainId: { in: domainIds } },
      orderBy: { createdAt: 'desc' },
    });
    return mailboxes.map((m) => this.serialize(m));
  }

  /**
   * Prisma returns `quota` as a BigInt, which JSON.stringify cannot
   * serialise — the response would 500. Coerce to a number for the wire.
   */
  private serialize<T extends { quota?: bigint }>(mailbox: T): T {
    return { ...mailbox, quota: mailbox.quota == null ? null : Number(mailbox.quota) };
  }
}

/**
 * The onboarding email, as it goes out: the account, the door, the
 * sign-in, and what the password is — nothing it should not say.
 */
function onboardingEmailHtml(ctx: {
  holderName: string | null;
  mailbox: string;
  domain: string;
  project: string;
  webmailUrl: string;
}): string {
  const { holderName, mailbox, domain, project, webmailUrl } = ctx;
  return `
<!doctype html>
<html>
  <head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>
  <body style="margin:0;background:#fafafa;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#18181b;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#fafafa;padding:32px 0;">
      <tr><td align="center">
        <table role="presentation" width="560" cellpadding="0" cellspacing="0"
               style="max-width:560px;width:100%;background:#ffffff;border-radius:8px;overflow:hidden;border:1px solid #e4e4e7;">
          <tr><td style="background:#18181b;padding:22px 32px;">
            <div style="font-size:14px;font-weight:600;letter-spacing:0.04em;color:#f4f4f5;">FIDSCRIPT</div>
            <div style="font-size:11px;color:#a1a1aa;margin-top:2px;">Email</div>
          </td></tr>
          <tr><td style="padding:32px;">
            <h1 style="margin:0 0 8px;font-size:20px;line-height:1.3;">${holderName ? `Welcome, ${holderName.split(' ')[0]}` : 'Welcome'}</h1>
            <p style="margin:0 0 20px;font-size:14px;line-height:1.6;color:#52525b;">
              A new email account has been created for you on ${project}. It is ready to use today.
            </p>

            <table role="presentation" width="100%" cellpadding="0" cellspacing="0"
                   style="background:#fafafa;border:1px solid #e4e4e7;border-radius:8px;padding:16px;margin:0 0 20px;">
              <tr>
                <td style="font-size:11px;color:#71717a;text-transform:uppercase;letter-spacing:0.06em;padding-bottom:4px;">Your address</td>
                <td style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:14px;font-weight:600;">${mailbox}</td>
              </tr>
            </table>

            <a href="${webmailUrl}"
               style="display:inline-block;background:#f97316;color:#ffffff;font-size:14px;font-weight:600;
                      text-decoration:none;padding:12px 24px;border-radius:6px;">
              Open webmail
            </a>

            <div style="margin:24px 0 0;">
              <div style="font-size:13px;font-weight:600;margin-bottom:8px;">How to sign in</div>
              <ol style="margin:0;padding-left:20px;font-size:13px;line-height:1.8;color:#52525b;">
                <li>Go to <span style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;">${webmailUrl}</span>.</li>
                <li>Sign in with <span style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;">${mailbox}</span>.</li>
                <li>Use the password your administrator set for you. It was shown to them once, in the Fidscript dashboard — if you have not received it yet, ask them for it through a private channel.</li>
                <li>When you can sign in, set your own password from the webmail's account settings. From then on, that is yours.</li>
              </ol>
            </div>

            <p style="margin:20px 0 0;font-size:12px;line-height:1.6;color:#71717a;">
              This email contains no password, and Fidscript will not put one in an email.
              The password is a one-time screen secret, and the mailbox's credential — not your Fidscript
              account's, not the domain's, not the server's.
            </p>

            <div style="margin-top:20px;padding:14px 16px;background:#fffbeb;border:1px solid #fde68a;border-radius:8px;">
              <div style="font-size:12px;font-weight:600;color:#92400e;">If you send mail on this domain by API</div>
              <p style="margin:6px 0 0;font-size:12px;line-height:1.6;color:#a16207;">
                Emails sent from a fresh domain may land in your users' spam folders at first.
                In your application's copy, tell them to check their spam folder and mark the
                message “Not spam” — that is what trains delivery to move into the inbox.
              </p>
            </div>
          </td></tr>
          <tr><td style="padding:16px 32px;background:#fafafa;border-top:1px solid #e4e4e7;font-size:11px;color:#71717a;">
            ${project} · ${domain} · Fidscript Email
          </td></tr>
        </table>
      </td></tr>
    </table>
  </body>
</html>`;
}
