/**
 * Email sync poll — single-account JMAP poll cycle.
 *
 * Encapsulates the per-account poll (state seed → queryChanges → Email/get
 * → process → commit) so EmailSyncPullService can stay focused on the
 * tick loop.
 */
import { Injectable, Logger } from '@nestjs/common';
import { StalwartJmapService } from '@/modules/email/stalwart/stalwart-core.service';
import { EmailSyncStateService } from './email-sync-state.service';
import { EmailSyncEmailMapperService, EmailRow } from './email-sync-email-mapper.service';
import { EmailSyncMessageStoreService } from './email-sync-message-store.service';
import { EmailSyncBroadcastService } from './email-sync-broadcast.service';

const BATCH_SIZE = 100;

@Injectable()
export class EmailSyncPollService {
  private readonly logger = new Logger(EmailSyncPollService.name);

  /**
   * Last-seen `Email/queryChanges` change-set per account (id → seen set).
   *
   * This Stalwart build ignores `sinceState`: whatever the committed cursor
   * is, `Email/queryChanges` re-reports the entire mailbox under `added`
   * with an unchanged `newQueryState` (verified live: passing the committed
   * state or '' both return the same full list). Without this memo, every
   * poll cycle re-fetched, re-upserted and re-broadcast the whole mailbox.
   * The memo lets a cycle process ONLY ids that are new since the previous
   * one; when the set is unchanged the cycle is a no-op. The memo is
   * in-memory — after an API restart the first cycle re-processes the
   * mailbox once (idempotent upsert + broadcast), which matches the
   * pre-existing restart behavior.
   */
  private readonly seen = new Map<string, Set<string>>();

  constructor(
    private stalwart: StalwartJmapService,
    private state: EmailSyncStateService,
    private broadcast: EmailSyncBroadcastService,
    private mapper: EmailSyncEmailMapperService,
    private messageStore: EmailSyncMessageStoreService,
  ) {}

  /**
   * Run a single poll cycle for one Stalwart account.
   *
   * Returns `didWork` — true when at least one email was new since the
   * previous cycle. The pull loop uses it to back off idle accounts.
   */
  async pollAccount(accountId: string): Promise<{ didWork: boolean }> {
    const existingCursor = await this.state.getCursor(accountId);
    if (!existingCursor) {
      await this.state.seedCursor(accountId);
      this.logger.debug(`Skipping initial poll for ${accountId} — cursor seeded`);
      return { didWork: false };
    }

    const changesResult = await this.fetchChanges(accountId, existingCursor.lastState);
    if (!changesResult) {
      this.logger.warn(`Email/queryChanges returned no result for account ${accountId}`);
      return { didWork: false };
    }

    const { newState, createdIds } = changesResult;
    const allChangedIds = [...createdIds];
    const prev = this.seen.get(accountId);
    // The server re-reports the full mailbox every cycle (sinceState is
    // ignored), so only ids unseen in the previous cycle are new mail.
    const freshIds = prev ? allChangedIds.filter((id) => !prev.has(id)) : allChangedIds;
    this.seen.set(accountId, new Set(allChangedIds));

    if (freshIds.length === 0) {
      if (allChangedIds.length === 0) {
        await this.state.recordEmptyPoll(accountId);
      }
      return { didWork: false };
    }

    this.logger.log(`Account ${accountId}: ${freshIds.length} new email(s) → syncing`);
    const emails = await this.fetchEmails(accountId, freshIds);
    if (emails) {
      await this.processEmails(accountId, emails, freshIds);
    }
    await this.state.commitState(accountId, newState);
    this.logger.log(`Account ${accountId}: synced ${freshIds.length} emails → state=${newState}`);
    return { didWork: true };
  }

  private async fetchChanges(accountId: string, sinceState: string): Promise<{
    newState: string; createdIds: string[];
  } | null> {
    const changesResp = await this.stalwart.jmapCall([
      ['Email/queryChanges', { accountId, sinceState, maxChanges: BATCH_SIZE, fetchRecords: false }, '0'],
    ]);
    // JMAP's queryChanges reports `added`/`removed`/`newQueryState` —
    // not createdIds/updatedIds. `added` entries may be id strings or
    // {id, index} objects, depending on the implementation.
    const raw = changesResp.methodResponses[0]?.[1] as {
      newQueryState?: string;
      added?: Array<string | { id?: string; index?: number }>;
      removed?: Array<string | { id?: string; index?: number }>;
    } | null;
    if (!raw) return null;
    const parseIds = (
      list: Array<string | { id?: string; index?: number }> | undefined,
    ) => (list ?? []).map((x) => (typeof x === 'string' ? x : x.id ?? ''));
    return {
      newState: raw.newQueryState ?? '',
      createdIds: parseIds(raw.added),
    };
  }

  private async fetchEmails(accountId: string, ids: string[]): Promise<EmailRow[] | null> {
    const resp = await this.stalwart.jmapCall([
      ['Email/get', {
        accountId, ids,
        properties: [
          'from', 'to', 'cc', 'bcc', 'subject', 'preview', 'bodyValues',
          'textBody', 'htmlBody', 'attachments', 'headers', 'keywords',
          'size', 'receivedAt', 'mailboxIds', 'messageId',
        ],
      }, '1'],
    ]);
    const result = resp.methodResponses[0]?.[1] as { list: Array<Record<string, unknown>> } | null;
    return result?.list ? (result.list as EmailRow[]) : null;
  }

  private async processEmails(accountId: string, emails: EmailRow[], createdIds: string[]): Promise<void> {
    for (const email of emails) {
      try {
        await this.processEmail(accountId, email, createdIds.includes(email.id ?? ''));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.error(`Failed to process email ${email.id}: ${msg}`);
      }
    }
  }

  private async processEmail(accountId: string, email: EmailRow, isNew: boolean): Promise<void> {
    const mapped = this.mapper.mapEmailRow(email);
    if (!mapped) {
      this.logger.warn(`Skipping email with no JMAP blob ID — subject=${(email.subject as string) ?? ''}`);
      return;
    }
    const mailbox = await this.mapper.resolveMailbox(accountId, email);
    if (!mailbox) {
      this.logger.debug(`Skipping email ${mapped.jmapMessageId} — no platform domain for account ${accountId}`);
      return;
    }
    const upserted = await this.messageStore.upsertMessage({
      blobId: mapped.blobId, mapped, mailboxId: mailbox.id, projectId: mailbox.projectId,
    });
    await this.broadcast.broadcastReceived(
      mailbox.projectId, mailbox.localPart, mailbox.id, isNew, {
        messageId: upserted.id, jmapMessageId: mapped.jmapMessageId,
        from: mapped.from, to: mapped.to, subject: mapped.subject,
        isRead: mapped.isRead, isStarred: mapped.isStarred, isDraft: mapped.isDraft,
        receivedAt: mapped.receivedAt, preview: upserted.preview,
      },
    );
  }
}
