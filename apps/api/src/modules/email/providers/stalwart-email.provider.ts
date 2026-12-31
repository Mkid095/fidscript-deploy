/**
 * Stalwart v0.16 email provider.
 *
 * Implements the full `IEmailProvider` interface using Stalwart's JMAP
 * admin protocol (the `urn:stalwart:jmap` capability, methods prefixed `x:`).
 *
 * Auth: HTTP Basic Auth on the JMAP endpoint. Stalwart v0.16 accepts
 * Basic Auth credentials (username + password) directly on the /jmap endpoint.
 * The password is the SHA-256 hash of the admin password stored in the
 * STALWART_RECOVERY_ADMIN secret (format: "admin:<sha256>").
 *
 * Resolution order for JMAP credentials:
 *   password
 *     1. Secret table (key 'STALWART_JMAP_PASSWORD')
 *     2. env var STALWART_JMAP_PASSWORD
 *     3. env var STALWART_ADMIN_TOKEN (the raw secret file content)
 *     4. env var STALWART_RECOVERY_ADMIN_HASH (the sha256 portion)
 *     5. dev fallback '7230f0d00120951ccadfa869b54fb642a3f97fd10da166a6cb8ff892e63275a4'
 *
 * The SMTP submission transport uses a separate credential:
 *   env STALWART_ADMIN_TOKEN or the file at STALWART_ADMIN_TOKEN_FILE (raw secret).
 *
 * Endpoint: `STALWART_JMAP_URL` (the HTTP listener root, NOT the `/jmap` path —
 * the SDK appends `/jmap` itself). Defaults to `http://fidscript_stalwart:8080/`.
 */
import { Injectable, Logger, InternalServerErrorException, ConflictException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AxiosInstance } from 'axios';
import { SecretsService } from '@/modules/infrastructure/secrets/secrets.service';
import { parseJmapCredential, StalwartJmapCredentials } from '@/modules/email/providers/stalwart-credential';
import {
  IEmailProvider,
  ProviderDomain,
  ProviderMailbox,
  ProviderAlias,
  CreateDomainInput,
  CreateMailboxInput,
  CreateAliasInput,
  ProviderMessage,
} from './i-email-provider';

interface JmapResponse {
  sessionState: string;
  methodResponses: Array<[string, Record<string, unknown>, string]>;
}

/**
 * Stalwart v0.16 returns `created.<key>` as an object `{ id }`, not a bare
 * id string (older builds returned the string). Normalise both so callers
 * always get the id string.
 */
function createdId(created: Record<string, unknown> | undefined, key: string): string | undefined {
  const value = created?.[key];
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && 'id' in value) {
    return String((value as { id: unknown }).id);
  }
  return undefined;
}

/**
 * Extract the DKIM TXT records from Stalwart's `dnsZoneFile`.
 *
 * Zone-file format, either single-line or parenthesised multi-line:
 *   v1-ed25519-20261106._domainkey.acme.com. IN TXT "v=DKIM1; k=ed25519; ..."
 *   v1-rsa-20261106._domainkey.acme.com. IN TXT (
 *       "v=DKIM1; k=rsa; ..."
 *   )
 * A value may be split across several quoted strings — they concatenate.
 * Only `._domainkey.` records are picked out; the MX/SPF/DMARC lines the
 * server also emits are the platform's to manage (see MailDnsService).
 */
function parseDkimTxtRecords(zoneFile: string): Array<{ name: string; value: string }> {
  const records: Array<{ name: string; value: string }> = [];
  const recordRe = /([A-Za-z0-9-]+_domainkey\.[A-Za-z0-9.-]+)\.\s+IN\s+TXT\s*(\((?:[^()]*)\)|"[^"]*")/g;
  for (const match of zoneFile.matchAll(recordRe)) {
    const name = match[1];
    const raw = match[2];
    const value = (raw.match(/"[^"]*"/g) ?? [])
      .map((chunk) => chunk.slice(1, -1))
      .join('')
      .trim();
    if (value) records.push({ name, value });
  }
  return records;
}

@Injectable()
export class StalwartEmailProvider implements IEmailProvider {
  private readonly logger = new Logger(StalwartEmailProvider.name);
  private readonly client: AxiosInstance;
  private readonly baseURL: string;
  private jmapCreds: StalwartJmapCredentials | null = null;

  constructor(private config: ConfigService, private secrets: SecretsService) {
    const rawUrl = this.config.get<string>('STALWART_JMAP_URL', 'http://fidscript_stalwart:8080');
    this.baseURL = rawUrl.replace(/\/+$/, '');

    const axios = require('axios');
    this.client = axios.create({
      baseURL: this.baseURL + '/jmap',
      headers: { 'Content-Type': 'application/json' },
      timeout: 15000,
    });
  }

  /** Resolve JMAP basic-auth credentials lazily. */
  private async resolveJmapCredentials(): Promise<StalwartJmapCredentials> {
    if (this.jmapCreds) return this.jmapCreds;

    const configuredUser = this.config.get<string>('STALWART_JMAP_USER', '');
    const pass = await this.resolveJmapPassword();

    this.jmapCreds = parseJmapCredential(configuredUser, pass);
    return this.jmapCreds;
  }

  private async resolveJmapPassword(): Promise<string> {
    // 1. Secret table
    const fromSecret = await this.secrets.tryGet(null, 'STALWART_JMAP_PASSWORD');
    if (fromSecret) return fromSecret;
    // 2. A mounted secrets file — the operator's rotated credential, kept out
    //    of git (STALWART_JMAP_PASSWORD_FILE points at the file path).
    const fromFile = this.readSecretFile('STALWART_JMAP_PASSWORD_FILE');
    if (fromFile) return fromFile;
    // 3. env var
    if (process.env.STALWART_JMAP_PASSWORD) return process.env.STALWART_JMAP_PASSWORD;
    // 4. raw admin token (the actual secret, not the SHA256)
    if (process.env.STALWART_ADMIN_TOKEN) return process.env.STALWART_ADMIN_TOKEN;
    // 5. env var containing the SHA256 hash (from docker-compose STALWART_RECOVERY_ADMIN)
    if (process.env.STALWART_RECOVERY_ADMIN_HASH) return process.env.STALWART_RECOVERY_ADMIN_HASH;
    // Fail closed. No hardcoded default password — one would outlive a rotation
    // and defeat the credential it was supposed to replace.
    return '';
  }

  /** Read a mounted secrets file (path in the named env var), trimmed. */
  private readSecretFile(envName: string): string {
    const path = process.env[envName];
    if (!path) return '';
    try {
      return require('fs').readFileSync(path, 'utf8').trim();
    } catch {
      return '';
    }
  }

  /**
   * Issue a JMAP method call. Standard JMAP allows batching; we keep it
   * single-call per request for readability — most call sites are simple.
   */
  private async call<T = Record<string, unknown>>(
    method: string,
    args: Record<string, unknown> = {},
  ): Promise<T> {
    try {
      const creds = await this.resolveJmapCredentials();
      const credentials = Buffer.from(`${creds.user}:${creds.pass}`).toString('base64');
      const response = await this.client.post<JmapResponse>('', {
        // `mail` is required for the Email/* and Mailbox/* methods (listMessages,
        // saveOutboundMessage); Stalwart answers `unknownMethod` for them when the
        // capability is not declared. It is additive — the admin session advertises
        // it — so the domain/account methods that only need `core` + `stalwart`
        // keep working.
        using: [
          'urn:ietf:params:jmap:core',
          'urn:ietf:params:jmap:mail',
          'urn:stalwart:jmap',
        ],
        methodCalls: [[method, args, '0']],
      }, {
        headers: { Authorization: `Basic ${credentials}` },
      });

      const [name, result] = response.data.methodResponses[0];
      if (name !== method) {
        throw new Error(`JMAP response method mismatch: expected ${method}, got ${name}`);
      }

      // Per-call error envelope: { type: 'error', description, ... }
      if ((result as { type?: string }).type === 'error') {
        const err = result as { type: string; description?: string };
        throw new Error(`Stalwart ${method} error: ${err.description ?? err.type}`);
      }
      return result as T;
    } catch (err) {
      if (err instanceof InternalServerErrorException) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(`Stalwart ${method} call failed: ${msg}`);
      throw new InternalServerErrorException(`Stalwart ${method}: ${msg}`);
    }
  }

  // ── Domains ───────────────────────────────────────────────────────

  async ensureDomain(input: CreateDomainInput): Promise<ProviderDomain> {
    const existing = (await this.listDomains()).find((d) => d.name === input.name);
    if (existing) {
      // Reconcile enabled/description if the caller asked for it.
      if (input.isEnabled !== undefined && existing.isEnabled !== input.isEnabled) {
        await this.call('x:Domain/set', {
          update: { [existing.id]: { isEnabled: input.isEnabled } },
        });
        return { ...existing, isEnabled: input.isEnabled };
      }
      return existing;
    }
    const result = await this.call<{ created: Record<string, string> }>('x:Domain/set', {
      create: {
        newDomain: {
          name: input.name,
          isEnabled: input.isEnabled ?? true,
          ...(input.description ? { description: input.description } : {}),
        },
      },
    });
    const id = createdId(result.created, 'newDomain');
    if (!id) throw new InternalServerErrorException('Stalwart did not return a domain id');
    return { id, name: input.name, isEnabled: input.isEnabled ?? true };
  }

  async listDomains(): Promise<ProviderDomain[]> {
    const result = await this.call<{ list: ProviderDomain[] }>('x:Domain/get', { ids: null });
    return result.list ?? [];
  }

  async deleteDomain(id: string): Promise<void> {
    await this.call('x:Domain/set', { destroy: [id] });
  }

  /**
   * The DKIM TXT records Stalwart currently wants in DNS for a domain.
   *
   * Stalwart auto-generates and rotates DKIM keys per domain
   * (`dkimManagement: Automatic` — selectors like `v1-ed25519-20261106`,
   * never a fixed `default`). The authoritative "publish these" list is the
   * server-composed `dnsZoneFile` on the Domain object, so it is parsed
   * here; when it is empty the structured `x:DkimSignature/get` store is
   * used instead. Callers publish the result as TXT records and re-read on
   * every run, which is what follows a rotation without hardcoding.
   */
  async listDomainDkimRecords(domainName: string): Promise<Array<{ name: string; value: string }>> {
    const domains = await this.listDomains();
    const domain = domains.find((d) => d.name.toLowerCase() === domainName.toLowerCase());
    if (!domain) return [];

    const full = await this.call<{ list: Array<{ id: string; dnsZoneFile?: string }> }>(
      'x:Domain/get',
      { ids: [domain.id], properties: ['name', 'dnsZoneFile'] },
    );
    const zoneFile = full.list?.[0]?.dnsZoneFile ?? '';
    const fromZoneFile = parseDkimTxtRecords(zoneFile);
    if (fromZoneFile.length > 0) return fromZoneFile;

    // Fallback: the signature store itself.
    const sigs = await this.call<{
      list: Array<{ selector: string; publicKey: string; domainId: string; stage?: string; '@type'?: string }>;
    }>('x:DkimSignature/get', { ids: null });
    return (sigs.list ?? [])
      .filter((s) => s.domainId === domain.id && s.stage !== 'retired' && s.stage !== 'expired')
      .map((s) => ({
        name: `${s.selector}._domainkey.${domain.name}`,
        value: `v=DKIM1; k=${s['@type']?.includes('Rsa') ? 'rsa' : 'ed25519'}; h=sha256; p=${s.publicKey}`,
      }));
  }

  // ── Mailboxes ─────────────────────────────────────────────────────

  async createMailbox(input: CreateMailboxInput): Promise<ProviderMailbox> {
    // Credentials in Stalwart v0.16 are an object map keyed by integer-string
    // (the `map<integer, Credential>` type). The first credential is `0` and
    // holds the user's primary password. See stalwartlabs/cli docs — the
    // "create account/user" example uses the exact shape below.
    const value: Record<string, unknown> = {
      '@type': 'User',
      name: input.name,
      domainId: input.domainId,
      credentials: {
        '0': { '@type': 'Password', secret: input.password },
      },
    };
    if (input.description) value.description = input.description;
    // NOTE: Stalwart v0.16's x:Account object has no `quotas` property —
    // sending it makes the whole create fail with "invalidPatch: Invalid key
    // for object property [quotas]". Quota is tracked as platform metadata
    // (EmailMailbox.quota), not pushed to the mail server.
    const result = await this.call<{
      created?: Record<string, unknown>;
      notCreated?: Record<string, { type?: string; objectId?: { object?: string; id?: string } }>;
    }>('x:Account/set', {
      create: { newAccount: value },
    });
    const id = createdId(result.created, 'newAccount');
    if (id) {
      return {
        id,
        name: input.name,
        email: `${input.name}@${await this.domainNameOf(input.domainId)}`,
        domainId: input.domainId,
        isEnabled: true,
        quotaBytes: input.quotaBytes ?? null,
      };
    }
    // The address already exists on the server. A Stalwart create of an
    // existing email does NOT return an error envelope — it answers 200 with
    // the key moved into `notCreated` as a primaryKeyViolation. That is a
    // collision, not a server fault: the mail server keeps ONE account per
    // address. Say so, specifically, and let the caller decide (reset the
    // password, or delete the existing mailbox); the platform never silently
    // shares one account across two mailbox rows.
    const not = result.notCreated?.newAccount;
    if (not?.type === 'primaryKeyViolation' || not?.type === 'uniqueKeyViolation') {
      const existingId = not.objectId?.id;
      const domainName = await this.domainNameOf(input.domainId);
      throw new ConflictException(
        `Mailbox ${input.name}@${domainName} already exists on the mail server` +
          (existingId ? ` (account ${existingId})` : '') +
          '; it cannot be re-created. Reset its password, or delete the existing mailbox first.',
      );
    }
    throw new InternalServerErrorException('Stalwart did not return an account id');
  }

  async getMailbox(id: string): Promise<ProviderMailbox | null> {
    const result = await this.call<{ list: Array<{ id: string; name: string; domainId: string; isEnabled: boolean }> }>(
      'x:Account/get',
      { ids: [id] },
    );
    const acct = (result.list ?? [])[0];
    if (!acct) return null;
    return {
      id: acct.id,
      name: acct.name,
      email: `${acct.name}@${await this.domainNameOf(acct.domainId)}`,
      domainId: acct.domainId,
      isEnabled: acct.isEnabled,
      quotaBytes: null,
    };
  }

  async listMailboxes(domainId?: string): Promise<ProviderMailbox[]> {
    // v0.16 supports x:Account/query with where filters — but the schema
    // doesn't expose it via the schema introspection (only `Account` and
    // `Account/get`/`Account/set` show up). We list and filter client-side
    // which is fine for a platform with < 10K accounts.
    const result = await this.call<{ list: Array<{ id: string; name: string; domainId: string; isEnabled: boolean }> }>(
      'x:Account/get',
      { ids: null },
    );
    const all = result.list ?? [];
    const filtered = domainId ? all.filter((a) => a.domainId === domainId) : all;
    return Promise.all(
      filtered.map(async (a) => ({
        id: a.id,
        name: a.name,
        email: `${a.name}@${await this.domainNameOf(a.domainId)}`,
        domainId: a.domainId,
        isEnabled: a.isEnabled,
        quotaBytes: null,
      })),
    );
  }

  async setMailboxPassword(id: string, newPassword: string): Promise<void> {
    await this.call('x:Account/set', {
      update: {
        [id]: { credentials: { '0': { '@type': 'Password', secret: newPassword } } },
      },
    });
  }

  /**
   * Ask the server the question only the server can answer: does this
   * mailbox sign in with this password?
   *
   * The check is a JMAP session opened as the mailbox itself — the user's
   * own Basic credentials, not the admin's. A mailbox that was created but
   * whose password does not open it is "created", not "verified"; this is
   * the call that separates the two.
   */
  async verifyMailboxAuth(
    email: string,
    password: string,
  ): Promise<{ verified: boolean; detail?: string }> {
    const axios = require('axios');
    const credentials = Buffer.from(`${email}:${password}`).toString('base64');

    // Resolve the account's JMAP id through the admin API — Stalwart's
    // listener answers no session GET, but Mailbox/query needs the id.
    let accountId: string | undefined;
    try {
      const mailboxes = await this.listMailboxes();
      accountId = mailboxes.find((m) => m.email === email)?.id;
      if (!accountId) {
        return { verified: false, detail: 'the mail server has no account for that address' };
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { verified: false, detail: `the mail server did not answer: ${msg}` };
    }

    try {
      // Now ask the account for its mailboxes as the mailbox itself: an
      // address whose password does not open it will not answer the query.
      const response = await axios.post(
        this.baseURL + '/jmap',
        {
          using: ['urn:ietf:params:jmap:core', 'urn:ietf:params:jmap:mail'],
          methodCalls: [['Mailbox/query', { accountId }, '0']],
        },
        {
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Basic ${credentials}`,
          },
          timeout: 15000,
        },
      );
      const [name, result] = response.data.methodResponses[0] as [
        string,
        { type?: string; description?: string },
      ];
      if (name !== 'Mailbox/query' || result?.type === 'error') {
        return { verified: false, detail: `the server answered ${result?.description ?? name}` };
      }
      return { verified: true };
    } catch (err) {
      const status = (err as { response?: { status?: number } }).response?.status;
      if (status === 401 || status === 403) {
        return { verified: false, detail: 'the mailbox did not sign in with that password' };
      }
      const msg = err instanceof Error ? err.message : String(err);
      // The server did not answer the question: neither verified nor
      // failed — unreachable, and the caller says so.
      return { verified: false, detail: `the mail server did not answer: ${msg}` };
    }
  }

  async setMailboxEnabled(id: string, enabled: boolean): Promise<void> {
    // v0.16: `isEnabled` is on the Account.User variant. Use the
    // generic update path with that field.
    await this.call('x:Account/set', { update: { [id]: { isEnabled: enabled } } });
  }

  async deleteMailbox(id: string): Promise<void> {
    await this.call('x:Account/set', { destroy: [id] });
  }

  // ── Aliases ───────────────────────────────────────────────────────

  async createAlias(input: CreateAliasInput): Promise<ProviderAlias> {
    // v0.16 has no top-level Alias object and — verified live on this build —
    // the Group variant has NO forwarding field (`accounts` / `aliases`
    // patches are rejected with invalidPatch). A Group account is therefore
    // the "this address exists and is accepted" primitive: mail to
    // `<name>@<domain>` no longer bounces as an unknown user. Where the
    // mail then goes is the platform's decision (the inbound service routes
    // every target type: mailbox, external, webhook), so the server side
    // deliberately carries no routing of its own.
    const value: Record<string, unknown> = {
      '@type': 'Group',
      name: input.name,
      domainId: input.domainId,
    };
    if (input.description) value.description = input.description;
    const result = await this.call<{ created: Record<string, unknown> }>('x:Account/set', {
      create: { newAlias: value },
    });
    const id = createdId(result.created, 'newAlias');
    if (!id) throw new InternalServerErrorException('Stalwart did not return an alias id');
    return {
      id,
      name: input.name,
      email: `${input.name}@${await this.domainNameOf(input.domainId)}`,
      domainId: input.domainId,
      isEnabled: true,
      targets: input.targets,
    };
  }

  async getAlias(id: string): Promise<ProviderAlias | null> {
    const mb = await this.getMailbox(id);
    if (!mb) return null;
    return {
      id: mb.id,
      name: mb.name,
      email: mb.email,
      domainId: mb.domainId,
      isEnabled: mb.isEnabled,
      targets: [],
    };
  }

  async listAliases(domainId?: string): Promise<ProviderAlias[]> {
    const all = await this.listMailboxes(domainId);
    return all.map((m) => ({
      id: m.id,
      name: m.name,
      email: m.email,
      domainId: m.domainId,
      isEnabled: m.isEnabled,
      targets: [],
    }));
  }

  async setAliasEnabled(id: string, enabled: boolean): Promise<void> {
    await this.setMailboxEnabled(id, enabled);
  }

  async setAliasTargets(id: string, accounts: string[]): Promise<void> {
    // No-op on the server: this build's Group has no forwarding field
    // (verified — `accounts`/`aliases` patches are rejected). Internal
    // delivery is expressed by the platform when the mail is received, so
    // changing the targets only updates the platform DB, which the caller
    // has already done. The call exists to keep the interface stable.
    this.logger.log(
      `setAliasTargets(${id}, ${accounts.length} account(s)) — server has no routing field; platform routes on receipt`,
    );
  }

  async deleteAlias(id: string): Promise<void> {
    await this.deleteMailbox(id);
  }

  // ── Message store ─────────────────────────────────────────────────

  async listMessages(
    mailboxId: string,
    filter: { folder?: string; unread?: boolean; limit?: number; offset?: number },
  ): Promise<ProviderMessage[]> {
    // Authenticate as the mailbox owner to read its messages. For now we
    // use the admin's session and filter by mailbox; the proper fix is to
    // use JMAP's `accountId` parameter (we have it cached). Implemented
    // in the inbox UI later.
    const args: Record<string, unknown> = {
      accountId: mailboxId,
      filter: { inMailbox: mailboxId } as Record<string, unknown>,
      sort: [{ property: 'receivedAt', isAscending: false }],
      limit: filter.limit ?? 50,
    };
    if (filter.unread !== undefined) (args.filter as Record<string, unknown>).unread = filter.unread;
    const result = await this.call<{
      ids: string[];
    }>('Email/query', args);
    if (!result.ids?.length) return [];
    const fetched = await this.call<{
      list: Array<{
        id: string;
        from: { email: string; name?: string };
        to: Array<{ email: string; name?: string }>;
        subject: string;
        receivedAt: string;
        keywords: Record<string, boolean>;
        preview: string;
        mailboxIds: Record<string, boolean>;
      }>;
    }>('Email/get', {
      accountId: mailboxId,
      ids: result.ids,
      properties: ['id', 'from', 'to', 'subject', 'receivedAt', 'keywords', 'preview', 'mailboxIds'],
    });
    return (fetched.list ?? []).map((m) => ({
      id: m.id,
      mailboxId,
      from: m.from?.email ?? '',
      to: (m.to ?? []).map((t) => t.email),
      subject: m.subject,
      receivedAt: m.receivedAt,
      isRead: !m.keywords?.$unread,
      isStarred: !!m.keywords?.$flagged,
      preview: m.preview ?? '',
      folder: Object.keys(m.mailboxIds ?? {}).find((k) => m.mailboxIds[k]) ?? 'Inbox',
    }));
  }

  async getMessage(id: string): Promise<ProviderMessage | null> {
    return null; // placeholder, see Email/get with full body
  }

  async setMessageRead(id: string, isRead: boolean): Promise<void> {
    await this.call('Email/set', {
      update: { [id]: { keywords: { $seen: isRead, $unread: !isRead } } },
    });
  }

  async setMessageStarred(id: string, starred: boolean): Promise<void> {
    await this.call('Email/set', {
      update: { [id]: { keywords: { $flagged: starred } } },
    });
  }

  async deleteMessages(ids: string[]): Promise<void> {
    if (!ids.length) return;
    await this.call('Email/set', { destroy: ids });
  }

  /**
   * Save an outbound copy of a message the platform sent into the owner
   * account's "Sent Items" mailbox (role `sent`), so it shows up under
   * "Sent" in webmail exactly like a message sent from the client.
   *
   * This runs under the admin JMAP credential but targets `accountId` —
   * verified against this Stalwart build: the admin session may create
   * messages in any account's mailbox. The Sent mailbox is created on
   * demand. Returns the new JMAP message id.
   */
  async saveOutboundMessage(input: {
    accountId: string;
    from: string;
    to?: string[];
    subject?: string;
    text?: string;
    html?: string;
    sentAt?: string;
  }): Promise<string> {
    const sentMailboxId = await this.ensureSentMailbox(input.accountId);

    const email: Record<string, unknown> = {
      from: [{ email: input.from }],
      subject: input.subject ?? '',
      mailboxIds: { [sentMailboxId]: true },
    };
    if (input.to && input.to.length > 0) email.to = input.to.map((address) => ({ email: address }));
    if (input.text) email.textBody = input.text;
    if (input.html) email.htmlBody = input.html;
    email.sentAt = input.sentAt ?? new Date().toISOString();

    const created = await this.call<{ created: Record<string, { id: string }> }>('Email/set', {
      accountId: input.accountId,
      create: { newSentEmail: email },
      onSuccess: 'reportChanges',
    });
    const id = created.created?.newSentEmail?.id;
    if (!id) throw new InternalServerErrorException('Stalwart did not return the created Sent message id');
    return id;
  }

  /**
   * The account's Sent mailbox id, creating it on demand. Stalwart ships a
   * standard "Sent Items" mailbox per account, but a freshly-provisioned or
   * hand-removed one is handled by falling back to a `Mailbox/set` create.
   */
  private async ensureSentMailbox(accountId: string): Promise<string> {
    const query = await this.call<{ ids: string[] }>('Mailbox/query', {
      accountId,
      filter: { role: 'sent' },
      limit: 1,
    });
    const existing = query.ids?.[0];
    if (existing) return existing;

    const created = await this.call<{ created: Record<string, { id: string }> }>('Mailbox/set', {
      create: { newSent: { accountId, name: 'Sent Items', role: 'sent' } },
    });
    const id = created.created?.newSent?.id;
    if (!id) throw new InternalServerErrorException('Stalwart did not create the Sent mailbox');
    return id;
  }

  // ── Helpers ───────────────────────────────────────────────────────

  /** Resolve a domain id to its name. */
  private async domainNameOf(domainId: string): Promise<string> {
    const result = await this.call<{ list: Array<{ id: string; name: string }> }>('x:Domain/get', {
      ids: [domainId],
    });
    return (result.list ?? [])[0]?.name ?? domainId;
  }
}
