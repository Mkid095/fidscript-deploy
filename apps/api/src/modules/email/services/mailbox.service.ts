/**
 * Mailbox service — facade.
 *
 * Split into:
 *   - MailboxCrudService — create / list / get / update / delete / suspend / activate / password-reset
 *   - MailboxAccessService — member management + permission checks
 *
 * Existing controllers depend on this facade for backward compatibility.
 */
import { Injectable, ConflictException } from '@nestjs/common';
import { MailboxCrudService } from './mailbox-crud.service';
import { MailboxAccessService } from './mailbox-access.service';
import { MailboxPermission } from './mailbox-access.service';
import { WebmailSsoService } from './webmail-sso.service';

@Injectable()
export class EmailMailboxService {
  constructor(
    private readonly crud: MailboxCrudService,
    private readonly access: MailboxAccessService,
    private readonly webmailSso: WebmailSsoService,
  ) {}

  // ── CRUD ─────────────────────────────────────────────────────────────
  createMailbox = (projectId: string, dto: Parameters<MailboxCrudService['createMailbox']>[1], ownerUserId?: string) =>
    this.crud.createMailbox(projectId, dto, ownerUserId);

  updateMailbox = (projectId: string, mailboxId: string, dto: Parameters<MailboxCrudService['updateMailbox']>[2]) =>
    this.crud.updateMailbox(projectId, mailboxId, dto);

  resetMailboxPassword = (
    projectId: string,
    mailboxId: string,
    dto: Parameters<MailboxCrudService['resetMailboxPassword']>[2],
  ) => this.crud.resetMailboxPassword(projectId, mailboxId, dto);

  deleteMailbox = (projectId: string, mailboxId: string) => this.crud.deleteMailbox(projectId, mailboxId);
  suspendMailbox = (projectId: string, mailboxId: string) => this.crud.suspendMailbox(projectId, mailboxId);
  activateMailbox = (projectId: string, mailboxId: string) => this.crud.activateMailbox(projectId, mailboxId);

  getMailbox = (projectId: string, mailboxId: string) => this.crud.getMailbox(projectId, mailboxId);
  listMailboxes = (projectId: string, domainId?: string) => this.crud.listMailboxes(projectId, domainId);

  /** The onboarding email, again — for the holder, without touching the mailbox. */
  resendOnboarding = (projectId: string, mailboxId: string) =>
    this.crud.resendOnboarding(projectId, mailboxId);

  /**
   * A short-lived signed link into webmail, already signed in as this
   * mailbox. The mailbox must exist on the mail server and be active — a
   * suspended or not-yet-provisioned mailbox cannot be signed in as.
   */
  issueWebmailSso = async (projectId: string, mailboxId: string) => {
    const mailbox = await this.crud.getMailbox(projectId, mailboxId);
    if (!mailbox.stalwartAccountId) {
      throw new ConflictException(
        'This mailbox has no mail-server account yet, so there is nothing to sign in as',
      );
    }
    if (mailbox.isActive === false) {
      throw new ConflictException(
        'This mailbox is suspended. Reactivate it before signing in.',
      );
    }
    const email = `${mailbox.localPart}@${mailbox.domain.domain}`;
    return this.webmailSso.issue({
      email,
      accountId: mailbox.stalwartAccountId,
      projectId,
    });
  };

  // ── Member Management ────────────────────────────────────────────────
  addMember = (mailboxId: string, projectId: string, dto: Parameters<MailboxAccessService['addMember']>[2]) =>
    this.access.addMember(mailboxId, projectId, dto);

  listMembers = (mailboxId: string, projectId: string) => this.access.listMembers(mailboxId, projectId);
  updateMember = (mailboxId: string, projectId: string, memberId: string, dto: Parameters<MailboxAccessService['updateMember']>[3]) =>
    this.access.updateMember(mailboxId, projectId, memberId, dto);
  removeMember = (mailboxId: string, projectId: string, memberId: string) =>
    this.access.removeMember(mailboxId, projectId, memberId);

  hasPermission = (
    mailboxId: string,
    userId: string | undefined,
    apiKeyId: string | undefined,
    permission: MailboxPermission,
  ) => this.access.hasPermission(mailboxId, userId, apiKeyId, permission);
}

// Re-export so existing import paths keep working.
export { MAILBOX_PERMISSIONS, ROLE_DEFAULTS, MailboxPermission } from './mailbox-access.service';
