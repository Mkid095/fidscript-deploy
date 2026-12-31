import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '@/prisma/prisma.service';
import { DnsProvider } from '@/modules/domains/providers/dns-provider.interface';
import { DkimService } from '@/modules/email/dns/dkim.service';
import { ProviderDkimRecord } from '@/modules/email/providers/i-email-provider';
import { CloudflarePrimitive } from '@/modules/infrastructure/primitives/cloudflare.primitive';
import { DnsEngineService } from '@/modules/domains/dns/dns-engine.service';
import { fidscriptEmailRecords, DnsRequirementContext, dmarcRecordValue } from '@/modules/domains/dns/dns-requirements';

/**
 * Email DNS orchestration — refactored to consume the Infrastructure layer.
 *
 * Every method takes `projectId` as its first argument. The Cloudflare
 * provider is resolved per-request via
 * `CloudflarePrimitive.getDnsProvider(projectId)` so the records land in
 * the customer's Cloudflare zone, not the platform's.
 *
 * Each record type (DKIM / MX / A / SPF / DMARC) is written and verified
 * independently: one type failing reports its own error and never blocks
 * the others. The reason for that shape is historical — when DKIM went
 * through a Stalwart endpoint that did not exist on this build, its error
 * aborted the whole write and the domain's MX was never published, which
 * is exactly how a domain can sit on a third-party relay for months.
 */

export interface RecordWriteResult {
  ok: boolean;
  written: string[];
  removed: string[];
  error?: string;
}

export interface EmailDnsSetupResult {
  dkim: RecordWriteResult;
  mx: RecordWriteResult;
  aRecord: RecordWriteResult;
  spf: RecordWriteResult;
  dmarc: RecordWriteResult;
  bimi: RecordWriteResult;
  /** The live Stalwart DKIM records this run published (empty when Stalwart had none). */
  dkimRecords: ProviderDkimRecord[];
  mxHost: string;
  aRecordHost: string;
  aRecordIp: string | null;
  spfRecord: string;
  dmarcRecord: string;
  /** The BIMI record value, when the domain carries a logo. */
  bimiRecord: string | null;
}

export interface EmailDnsVerification {
  dkim: boolean;
  spf: boolean;
  dmarc: boolean;
  mx: boolean;
  /** True when the `_bimi` record is present; `false` when it is not expected. */
  bimi: boolean;
  /**
   * The apex MX target actually in the zone, lowest priority first —
   * `null` when there is no MX at all. `mx === true` only when this is
   * the platform's mail host; a third-party target (GoDaddy eforward,
   * a forwarder, …) shows up here so the UI can say *where* the MX is.
   */
  mxActualHost: string | null;
  /** The live Stalwart DKIM selector names this domain should carry. */
  dkimNames: string[];
  /** True when a check could not be performed (no zone / no Stalwart keys). */
  unverifiable: boolean;
}

@Injectable()
export class MailDnsService {
  private readonly logger = new Logger(MailDnsService.name);

  /**
   * Short-TTL memo of `verifyEmailDns` results, keyed `projectId:domain`.
   *
   * A single verification fans out to a Stalwart DKIM listing plus a Cloudflare
   * zone lookup and up to five record listings — that is ~1s of external
   * network on every hit, and the dashboard's Email tab asks for it on each
   * load. DNS records do not change second-to-second, so a fresh answer is
   * fine to reuse for ~45s: the display path reads the cache, and anything
   * that just wrote records (setup / an explicit "verify now") either passes
   * `fresh` to recompute or clears the entry, so no screen is ever stuck on a
   * stale "pending". Fault states (Stalwart down / no zone) are NOT cached —
   * they are transient and would otherwise mask a recovery for the whole TTL.
   */
  private readonly dnsVerifyCache = new Map<string, { at: number; value: EmailDnsVerification }>();
  private static readonly DNS_VERIFY_CACHE_TTL_MS = 45_000;

  constructor(
    private dkimService: DkimService,
    private cloudflare: CloudflarePrimitive,
    private config: ConfigService,
    private prisma: PrismaService,
    private engine: DnsEngineService,
  ) {}

  private mailHostOf(domain: string): string {
    return `mail.${domain}`;
  }

  private spfOf(serverIp?: string): string {
    // `mx` covers the mail host's A (written in the same pass); `ip4` pins the
    // outbound VPS IP so the record stays correct even if the MX target moves.
    // Soft-fail during warm-up.
    return serverIp ? `v=spf1 mx ip4:${serverIp} ~all` : 'v=spf1 mx ~all';
  }

  private dmarcOf(domain: string, policy?: string, rua?: string): string {
    return dmarcRecordValue(
      domain,
      policy === 'none' || policy === 'reject' ? policy : 'quarantine',
      rua,
    );
  }

  /**
   * The DMARC aggregate-report mailbox, centralised at the platform when the
   * operator sets DMARC_RUA_MAILBOX; otherwise undefined (the record keeps the
   * domain's own `dmarc@<domain>`).
   */
  private dmarcRuaMailbox(): string | undefined {
    return this.config.get<string>('DMARC_RUA_MAILBOX') || undefined;
  }

  private bimiOf(domain: string, logoUrl?: string | null): string | null {
    return logoUrl ? `v=BIMI1; l=${logoUrl}` : null;
  }

  /**
   * The domain's brand settings (DMARC policy, BIMI logo URL), when the
   * email domain row exists. Absent row means the defaults stand: the
   * quarantine policy and no `_bimi` record.
   */
  private async brandSettingsOf(projectId: string, domain: string) {
    return this.prisma.emailDomain.findFirst({
      where: { projectId, domain },
      select: { dmarcPolicy: true, bimiLogoUrl: true },
    });
  }

  /**
   * Set up all email DNS records for a project's domain:
   *   1. DKIM — every record Stalwart currently wants (auto-rotated selectors)
   *   2. A    — mail.<domain> → SERVER_IP, so the MX target resolves
   *   3. MX   — the apex's MX set is normalised to mail.<domain>; a
   *              third-party MX (a forwarder, a legacy relay) is removed
   *   4. SPF  — apex v=spf1
   *   5. DMARC — _dmarc.<domain>
   *
   * Each step reports independently (see `EmailDnsSetupResult`); the only
   * hard failures are "no DNS connection" and "no zone".
   */
  /**
   * Set up all email DNS records for a project's domain.
   *
   * The preferred path routes through the shared DNS engine so every record
   * is tracked and snapshotted in the ownership ledger (with source
   * `email`), and foreign apex MX is normalised in an audited way. That is
   * what makes a later deprovision put the customer's mail records back.
   * Without a deployment Domain row to track against, it falls back to the
   * legacy direct write (correct, but untracked).
   */
  async setupEmailDns(
    projectId: string,
    domain: string,
    opts: {
      domainId?: string;
      confirmed?: boolean;
      brandOverride?: { bimiLogoUrl?: string | null; dmarcPolicy?: 'none' | 'quarantine' | 'reject' | null };
    } = {},
  ): Promise<EmailDnsSetupResult> {
    const ledgerDomainId = opts.domainId ?? (await this.ledgerDomainIdFor(projectId, domain));
    const result = ledgerDomainId
      ? await this.engineSetup(projectId, domain, ledgerDomainId, opts.confirmed ?? true, opts.brandOverride)
      : await this.legacySetupEmailDns(projectId, domain, opts.brandOverride);
    // Something just rewrote what the zone carries — a memoized verification
    // is now a lie; drop it so the next read recomputes.
    this.clearEmailDnsCache(projectId, domain);
    return result;
  }

  /** The engine path: desired records are written and tracked; the apex MX is normalised. */
  private async engineSetup(
    projectId: string,
    domain: string,
    ledgerDomainId: string,
    confirmed: boolean,
    brandOverride?: { bimiLogoUrl?: string | null; dmarcPolicy?: 'none' | 'quarantine' | 'reject' | null },
  ): Promise<EmailDnsSetupResult> {
    const serverIp = this.config.get<string>('SERVER_IP') ?? '';
    const dkimRecords = await this.dkimService.listDkimRecords(domain).catch(() => []);
    const brand = await this.brandSettingsOf(projectId, domain);
    const ctx: DnsRequirementContext = {
      domain,
      apexDomain: this.isApex(domain),
      serverIp,
      dkimRecords,
      dmarcPolicy: brandOverride?.dmarcPolicy ?? (brand?.dmarcPolicy as 'none' | 'quarantine' | 'reject') ?? 'quarantine',
      dmarcRua: this.dmarcRuaMailbox(),
      bimiLogoUrl: brandOverride?.bimiLogoUrl ?? brand?.bimiLogoUrl ?? undefined,
    };
    const desired = fidscriptEmailRecords(ctx).records;
    // First, claim anything that already stands at its value: the legacy
    // untracked path left real records in the zone that are not in the ledger,
    // and a later deprovision has no handle on them. Adopting is read-only and
    // snapshots each one before the write below claims it — so the customer
    // does not have to re-run setup just to get existing records tracked.
    await this.engine.adopt(ledgerDomainId, projectId, domain, desired).catch(() => undefined);
    const outcome = await this.engine.apply(ledgerDomainId, projectId, domain, desired, { confirmed });
    // A left-over third-party MX would split delivery; normalise it away only
    // when the switch was confirmed.
    await this.engine
      .normalizeMxSet(ledgerDomainId, projectId, domain, this.mailHostOf(domain), confirmed)
      .catch(() => undefined);
    // A zone with two SPF records is non-deterministic; consolidate it.
    await this.normalizeSpf(projectId, domain, this.spfOf(serverIp)).catch(() => undefined);
    return this.toSetupResult(outcome, ctx, dkimRecords);
  }

  private isApex(domain: string): boolean {
    return !domain.startsWith('www.') && domain.split('.').length === 2;
  }

  /**
   * The records the email DNS writer publishes for this domain — SPF,
   * DMARC, DKIM set, MX, mail-host A's, BIMI — computed with the SAME
   * builder and the SAME context the write path uses, and written to
   * nothing.
   *
   * UI panels compare live DNS against THIS, never against their own
   * hardcoded copy: soostori.co.ke's healthy SPF/DMARC read "missing" on
   * the panel for a week because the panel still wanted `v=spf1 mx ~all`
   * and a customer-rua DMARC while this writer had moved on to the
   * `ip4:` SPF and the platform rua. One builder, one answer.
   */
  async desiredEmailRecords(
    projectId: string,
    domain: string,
  ): Promise<ReturnType<typeof fidscriptEmailRecords>> {
    const serverIp = this.config.get<string>('SERVER_IP') ?? '';
    const dkimRecords = await this.dkimService.listDkimRecords(domain).catch(() => []);
    const brand = await this.brandSettingsOf(projectId, domain);
    const ctx: DnsRequirementContext = {
      domain,
      apexDomain: this.isApex(domain),
      serverIp,
      dkimRecords,
      dmarcPolicy: (brand?.dmarcPolicy as 'none' | 'quarantine' | 'reject') ?? 'quarantine',
      dmarcRua: this.dmarcRuaMailbox(),
      bimiLogoUrl: brand?.bimiLogoUrl ?? undefined,
    };
    return fidscriptEmailRecords(ctx);
  }

  /** The deployment Domain row's id is the ledger's owner; email rides on it. */
  private async ledgerDomainIdFor(projectId: string, domain: string): Promise<string | null> {
    const byName = await this.prisma.domain
      .findFirst({ where: { projectId, domain }, select: { id: true } })
      .catch(() => null);
    if (byName) return byName.id;
    const any = await this.prisma.domain
      .findFirst({ where: { projectId }, select: { id: true } })
      .catch(() => null);
    return any?.id ?? null;
  }

  /** Fold the engine's per-record outcome back into the result shape callers read. */
  private toSetupResult(
    outcome: import('@/modules/domains/dns/dns-engine.service').ApplyOutcome,
    ctx: DnsRequirementContext,
    dkimRecords: ProviderDkimRecord[],
  ): EmailDnsSetupResult {
    const spfRecord = this.spfOf(ctx.serverIp);
    const dmarcRecord = this.dmarcOf(ctx.domain, ctx.dmarcPolicy, ctx.dmarcRua);
    const bimiRecord = this.bimiOf(ctx.domain, ctx.bimiLogoUrl);
    const mailHost = this.mailHostOf(ctx.domain);
    const serverIp = ctx.serverIp;

    const resFor = (type: string, nameMatch?: (n: string) => boolean): RecordWriteResult => {
      const rows = outcome.perRecord.filter(
        (r) => r.type === type && (!nameMatch || nameMatch(r.name)),
      );
      const ok = rows.every((r) => r.status !== 'error');
      return {
        ok,
        written: rows.filter((r) => r.status === 'created' || r.status === 'updated').map((r) => r.name),
        removed: [],
        ...(rows.some((r) => r.status === 'error') ? { error: 'A record could not be written.' } : {}),
      };
    };

    return {
      dkim: resFor('TXT', (n) => n.includes('._domainkey.')),
      mx: resFor('MX'),
      // All three A names: the MX target (mail.) plus the client-facing
      // imap./smtp. hosts that third-party apps connect to.
      aRecord: resFor('A', (n) => n === mailHost || n === `imap.${ctx.domain}` || n === `smtp.${ctx.domain}`),
      spf: resFor('TXT', (n) => n === ctx.domain && true),
      dmarc: resFor('TXT', (n) => n === `_dmarc.${ctx.domain}`),
      // No logo: nothing to write and nothing that failed.
      bimi: bimiRecord
        ? resFor('TXT', (n) => n === `_bimi.${ctx.domain}`)
        : { ok: true, written: [], removed: [] },
      dkimRecords,
      mxHost: mailHost,
      aRecordHost: mailHost,
      aRecordIp: serverIp || null,
      spfRecord,
      dmarcRecord,
      bimiRecord,
    };
  }

  /**
   * The original direct write, kept for email-only domains with no
   * deployment Domain row to track against.
   */
  async legacySetupEmailDns(
    projectId: string,
    domain: string,
    brandOverride?: { bimiLogoUrl?: string | null; dmarcPolicy?: 'none' | 'quarantine' | 'reject' | null },
  ): Promise<EmailDnsSetupResult> {
    const dns = await this.cloudflare.getDnsProvider(projectId);
    if (!dns) throw new Error(`No Cloudflare connection for project ${projectId}.`);
    const zoneId = await dns.getZoneId(domain);
    if (!zoneId) throw new Error(`DNS zone for ${domain} not found.`);

    const mailHost = this.mailHostOf(domain);
    const spfRecord = this.spfOf(this.config.get<string>('SERVER_IP'));
    const brand = await this.brandSettingsOf(projectId, domain);
    const dmarcPolicy = brandOverride?.dmarcPolicy ?? (brand?.dmarcPolicy as 'none' | 'quarantine' | 'reject') ?? 'quarantine';
    const bimiLogoUrl = brandOverride?.bimiLogoUrl ?? brand?.bimiLogoUrl ?? null;
    const dmarcRecord = this.dmarcOf(domain, dmarcPolicy, this.dmarcRuaMailbox());
    const bimiRecord = this.bimiOf(domain, bimiLogoUrl);

    // ── 1. DKIM — the live Stalwart records; independent of everything else ─
    const dkim: RecordWriteResult = { ok: true, written: [], removed: [] };
    let dkimRecords: ProviderDkimRecord[] = [];
    try {
      dkimRecords = await this.dkimService.listDkimRecords(domain);
      if (dkimRecords.length === 0) {
        dkim.ok = false;
        dkim.error = 'Stalwart has no DKIM records for this domain yet.';
      } else {
        for (const record of dkimRecords) {
          await this.ensureTxt(dns, zoneId, record.name, record.value, dkim);
        }
      }
    } catch (err) {
      dkim.ok = false;
      dkim.error = err instanceof Error ? err.message : String(err);
      this.logger.warn(`DKIM step for ${domain}: ${dkim.error}`);
    }

    // ── 2. A record for the mail host — the MX is only real if this resolves ─
    const aRecord: RecordWriteResult = { ok: true, written: [], removed: [] };
    const serverIp = this.config.get<string>('SERVER_IP') ?? '';
    if (!serverIp) {
      aRecord.ok = false;
      aRecord.error = 'SERVER_IP is not configured — the mail host cannot be pointed at the server.';
    } else {
      try {
        await this.ensureA(dns, zoneId, mailHost, serverIp, aRecord);
      } catch (err) {
        aRecord.ok = false;
        aRecord.error = err instanceof Error ? err.message : String(err);
      }
    }

    // ── 3. MX — normalise the apex to the platform mail host ─
    const mx: RecordWriteResult = { ok: true, written: [], removed: [] };
    try {
      await this.replaceMxSet(dns, zoneId, domain, mailHost, mx);
    } catch (err) {
      mx.ok = false;
      mx.error = err instanceof Error ? err.message : String(err);
    }

    // ── 4. SPF — apex, replacing only previous SPF records ─
    const spf: RecordWriteResult = { ok: true, written: [], removed: [] };
    try {
      await this.ensureSpf(dns, zoneId, domain, spfRecord, spf);
    } catch (err) {
      spf.ok = false;
      spf.error = err instanceof Error ? err.message : String(err);
    }

    // ── 5. DMARC ─
    const dmarc: RecordWriteResult = { ok: true, written: [], removed: [] };
    try {
      await this.ensureTxt(dns, zoneId, `_dmarc.${domain}`, dmarcRecord, dmarc);
    } catch (err) {
      dmarc.ok = false;
      dmarc.error = err instanceof Error ? err.message : String(err);
    }

    // ── 6. BIMI — only when the domain carries a logo ─
    const bimi: RecordWriteResult = { ok: true, written: [], removed: [] };
    if (bimiRecord) {
      try {
        await this.ensureTxt(dns, zoneId, `_bimi.${domain}`, bimiRecord, bimi);
      } catch (err) {
        bimi.ok = false;
        bimi.error = err instanceof Error ? err.message : String(err);
      }
    }

    return {
      dkim,
      mx,
      aRecord,
      spf,
      dmarc,
      bimi,
      dkimRecords,
      mxHost: mailHost,
      aRecordHost: mailHost,
      aRecordIp: serverIp || null,
      spfRecord,
      dmarcRecord,
      bimiRecord,
    };
  }

  /**
   * Re-publish the full email record set for a name, with the brand
   * settings (DMARC policy, BIMI logo) folded into it. The engine path when
   * a ledger owner exists, the legacy writer otherwise. Brand overrides
   * win over the stored values — that is how "just changed the logo"
   * republishes without re-reading the row.
   */
  async republishEmailRecords(
    projectId: string,
    domain: string,
    overrides: { bimiLogoUrl?: string | null; dmarcPolicy?: string | null } = {},
  ): Promise<EmailDnsSetupResult> {
    return this.setupEmailDns(projectId, domain, {
      confirmed: true,
      brandOverride: {
        bimiLogoUrl: overrides.bimiLogoUrl === undefined ? undefined : overrides.bimiLogoUrl ?? undefined,
        dmarcPolicy: overrides.dmarcPolicy === undefined ? undefined : (overrides.dmarcPolicy as 'none' | 'quarantine' | 'reject') ?? undefined,
      },
    });
  }

  /**
   * Read-only recheck of the five record types, plus the truth the caller
   * needs to explain a failure: which MX host is actually there, and which
   * DKIM selectors Stalwart wants.
   */
  async verifyEmailDns(
    projectId: string,
    domain: string,
    opts?: { fresh?: boolean },
  ): Promise<EmailDnsVerification> {
    const key = `${projectId}:${domain}`;
    if (!opts?.fresh) {
      const hit = this.dnsVerifyCache.get(key);
      if (hit && Date.now() - hit.at < MailDnsService.DNS_VERIFY_CACHE_TTL_MS) {
        return hit.value;
      }
    }
    const result = await this.computeEmailDnsVerification(projectId, domain);
    // Only a real answer gets memoized. `unverifiable` is a fault or no-zone
    // state — caching it would mask a Stalwart/provider recovery for the TTL.
    if (!result.unverifiable) {
      this.dnsVerifyCache.set(key, { at: Date.now(), value: result });
    }
    return result;
  }

  /**
   * Drop memoized verifications, called after something rewrote what the zone
   * should carry so the next read is honest. `projectId`+`domain` for one, a
   * bare `projectId` for that project's domains, neither for everything.
   */
  clearEmailDnsCache(projectId?: string, domain?: string): void {
    if (projectId === undefined && domain === undefined) {
      this.dnsVerifyCache.clear();
      return;
    }
    if (projectId !== undefined && domain !== undefined) {
      this.dnsVerifyCache.delete(`${projectId}:${domain}`);
      return;
    }
    const isMatch = (k: string) =>
      projectId !== undefined ? k.startsWith(`${projectId}:`) : k.endsWith(`:${domain}`);
    for (const k of [...this.dnsVerifyCache.keys()]) if (isMatch(k)) this.dnsVerifyCache.delete(k);
  }

  private async computeEmailDnsVerification(
    projectId: string,
    domain: string,
  ): Promise<EmailDnsVerification> {
    const mailHost = this.mailHostOf(domain);
    const empty: EmailDnsVerification = {
      dkim: false,
      spf: false,
      dmarc: false,
      mx: false,
      bimi: false,
      mxActualHost: null,
      dkimNames: [],
      unverifiable: true,
    };

    // When the domain carries a logo, the `_bimi` check is "the record
    // points exactly where the logo is served".
    const brand = await this.brandSettingsOf(projectId, domain);
    const bimiExpected = brand?.bimiLogoUrl ?? null;

    let liveDkim: ProviderDkimRecord[] = [];
    try {
      liveDkim = await this.dkimService.listDkimRecords(domain);
    } catch {
      // Stalwart unreachable: nothing can be judged.
      return { ...empty, unverifiable: true };
    }

    const dns = await this.engine.providerFor(projectId);
    if (!dns) return empty;
    const zoneId = await dns.getZoneId(domain);
    if (!zoneId) return empty;

    const [apexTxt, dmarcTxt, apexMx, bimiTxt] = await Promise.all([
      dns.listRecords({ zoneId, name: domain, type: 'TXT' }),
      dns.listRecords({ zoneId, name: `_dmarc.${domain}`, type: 'TXT' }),
      dns.listRecords({ zoneId, name: domain, type: 'MX' }),
      dns.listRecords({ zoneId, name: `_bimi.${domain}`, type: 'TXT' }),
    ]);

    // MX: the lowest-priority-number target wins; report it either way.
    const mxSorted = [...apexMx].sort((a, b) => (a.priority ?? 0) - (b.priority ?? 0));
    const mxActualHost = mxSorted[0]?.content ?? null;

    // DKIM: every live selector must be present with the exact value.
    let dkim = liveDkim.length > 0;
    if (dkim) {
      const zoneRecords = await dns.listRecords({ zoneId, type: 'TXT' }).catch(() => []);
      dkim = liveDkim.every((want) =>
        zoneRecords.some((r) => r.name === want.name && r.content === want.value),
      );
    }

    // SPF: exactly one, and it is our authoritative record. A stray/legacy
    // `v=spf1` (a forwarder, a second record) fails this so the drift repair
    // consolidates it back to a single authoritative record.
    //
    // Cloudflare stores some legacy TXT records with the wrapping quote
    // characters included (`"v=spf1 …"`), which `startsWith('v=spf1')` misses
    // entirely — that is exactly the shape of the stray that made two-record
    // zones slip past every check. Match on the quote-stripped value.
    const isSpf = (value: string) =>
      value.replace(/^"|"$/g, '').trim().startsWith('v=spf1');
    const spfRecords = apexTxt.filter((r) => isSpf(r.content));
    const spf =
      spfRecords.length === 1 &&
      spfRecords[0].content.replace(/^"|"$/g, '').trim() ===
        this.spfOf(this.config.get<string>('SERVER_IP'));

    return {
      dkim,
      spf,
      dmarc: dmarcTxt.some((r) => r.content.startsWith('v=DMARC1')),
      mx: mxActualHost === mailHost,
      bimi: bimiExpected
        ? bimiTxt.some((r) => r.content.startsWith('v=BIMI1') && r.content.includes(`l=${bimiExpected}`))
        : false,
      mxActualHost,
      dkimNames: liveDkim.map((r) => r.name),
      unverifiable: false,
    };
  }

  async verifyOwnership(projectId: string, domain: string, token: string): Promise<boolean> {
    const dns = await this.engine.providerFor(projectId);
    if (!dns) return false;
    const zoneId = await dns.getZoneId(domain);
    if (!zoneId) return false;
    const recordName = `${token}._email.${domain}`;
    const records = await dns.listRecords({ zoneId, name: recordName, type: 'TXT' });
    return records.some((r) => r.content === token);
  }

  // ── writers ──────────────────────────────────────────────────────

  /** Idempotent TXT upsert: replace any differing content at the name. */
  private async ensureTxt(
    dns: DnsProvider,
    zoneId: string,
    name: string,
    content: string,
    result: RecordWriteResult,
  ): Promise<void> {
    const existing = await dns.listRecords({ zoneId, name, type: 'TXT' });
    if (existing.some((r) => r.content === content)) return;
    for (const r of existing) {
      await dns.deleteRecord({ zoneId, recordId: r.id });
      result.removed.push(`${name} (${r.content.slice(0, 40)}…)`);
    }
    await dns.createRecord({ zoneId, type: 'TXT', name, content, ttl: 300 });
    result.written.push(name);
    this.logger.log(`TXT upserted: ${name}`);
  }

  private async ensureA(
    dns: DnsProvider,
    zoneId: string,
    host: string,
    ip: string,
    result: RecordWriteResult,
  ): Promise<void> {
    const existing = await dns.listRecords({ zoneId, name: host, type: 'A' });
    if (existing.some((r) => r.content === ip)) return;
    for (const r of existing) {
      await dns.deleteRecord({ zoneId, recordId: r.id });
      result.removed.push(`${host} A (${r.content})`);
    }
    await dns.createRecord({ zoneId, type: 'A', name: host, content: ip, ttl: 300 });
    result.written.push(`${host} → ${ip}`);
    this.logger.log(`A upserted: ${host} → ${ip}`);
  }

  /**
   * Normalise the apex MX set to exactly the platform mail host.
   * Removing the others is the point: a legacy forwarder MX left in place
   * splits delivery between it and the platform, which is how "relay
   * access denied" bounces survive a "successful" setup.
   */
  private async replaceMxSet(
    dns: DnsProvider,
    zoneId: string,
    domain: string,
    mailHost: string,
    result: RecordWriteResult,
  ): Promise<void> {
    const existing = await dns.listRecords({ zoneId, name: domain, type: 'MX' });
    const kept = existing.filter((r) => r.content === mailHost);
    for (const r of existing) {
      if (r.content === mailHost) continue;
      await dns.deleteRecord({ zoneId, recordId: r.id });
      result.removed.push(`MX ${r.content} (pri ${r.priority})`);
      this.logger.log(`Removed non-platform MX ${r.content} from ${domain}`);
    }
    if (kept.length === 0) {
      await dns.createRecord({ zoneId, type: 'MX', name: domain, content: mailHost, priority: 10, ttl: 300 });
      result.written.push(`MX ${mailHost} (pri 10)`);
      this.logger.log(`MX upserted: ${domain} → ${mailHost}`);
    }
  }

  /**
   * Consolidate to a single authoritative SPF record. When the apex already
   * carries the target value the stray `v=spf1` records (a forwarder, a
   * legacy mail include, a second record from another tool) are deleted so
   * the receiver sees exactly one policy. The target record itself is kept
   * even when it is the only one.
   */
  private async normalizeSpf(projectId: string, domain: string, target: string): Promise<void> {
    const dns = await this.engine.providerFor(projectId);
    if (!dns) return;
    const zoneId = await dns.getZoneId(domain);
    if (!zoneId) return;
    const existing = await dns.listRecords({ zoneId, name: domain, type: 'TXT' });
    // Quote-stripped: the stray records are the quoted ones, which a raw
    // startsWith('v=spf1') filter never saw.
    const isSpf = (v: string) => v.replace(/^"|"$/g, '').trim().startsWith('v=spf1');
    const normalizedTarget = target.replace(/^"|"$/g, '').trim();
    const spf = existing.filter((r) => isSpf(r.content));
    if (spf.length <= 1) return;
    for (const r of spf) {
      if (r.content.replace(/^"|"$/g, '').trim() === normalizedTarget) continue;
      await dns.deleteRecord({ zoneId, recordId: r.id });
      this.logger.log(`Removed stray SPF from ${domain}: ${r.content}`);
    }
  }

  /** Apex SPF: replace only previous SPF records, never unrelated TXT. */
  private async ensureSpf(
    dns: DnsProvider,
    zoneId: string,
    domain: string,
    content: string,
    result: RecordWriteResult,
  ): Promise<void> {
    const existing = await dns.listRecords({ zoneId, name: domain, type: 'TXT' });
    // Some records carry a wrapping quote (`"v=spf1 …"`); compare stripped.
    const isSpf = (v: string) => v.replace(/^"|"$/g, '').trim().startsWith('v=spf1');
    const spf = existing.filter((r) => isSpf(r.content));
    const target = content.replace(/^"|"$/g, '').trim();
    if (spf.some((r) => r.content.replace(/^"|"$/g, '').trim() === target)) return;
    for (const r of spf) {
      await dns.deleteRecord({ zoneId, recordId: r.id });
      result.removed.push(`SPF (${r.content})`);
    }
    await dns.createRecord({ zoneId, type: 'TXT', name: domain, content, ttl: 300 });
    result.written.push(content);
    this.logger.log(`SPF upserted on ${domain}`);
  }

  /**
   * Remove a retired DKIM selector's TXT from the customer zone. Only
   * records whose content is a DKIM public key are touched — anything else
   * at that name (or any record at a different name) is left alone, so a
   * mistaken call can never delete unrelated DNS.
   */
  async removeDkimSelector(projectId: string, domain: string, selectorName: string): Promise<void> {
    const dns = await this.engine.providerFor(projectId);
    if (!dns) return;
    const zoneId = await dns.getZoneId(domain);
    if (!zoneId) return;
    const existing = await dns.listRecords({ zoneId, name: selectorName, type: 'TXT' });
    for (const r of existing) {
      const content = r.content.replace(/^"|"$/g, '').trim();
      if (!content.startsWith('v=DKIM1')) continue; // never touch non-DKIM TXT
      await dns.deleteRecord({ zoneId, recordId: r.id });
      this.logger.log(`Removed retired DKIM TXT: ${selectorName} (${domain})`);
    }
  }
}
