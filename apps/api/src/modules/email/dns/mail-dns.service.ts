import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DnsProvider } from '@/modules/domains/providers/dns-provider.interface';
import { DkimService } from '@/modules/email/dns/dkim.service';
import { ProviderDkimRecord } from '@/modules/email/providers/i-email-provider';
import { CloudflarePrimitive } from '@/modules/infrastructure/primitives/cloudflare.primitive';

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
  /** The live Stalwart DKIM records this run published (empty when Stalwart had none). */
  dkimRecords: ProviderDkimRecord[];
  mxHost: string;
  aRecordHost: string;
  aRecordIp: string | null;
  spfRecord: string;
  dmarcRecord: string;
}

export interface EmailDnsVerification {
  dkim: boolean;
  spf: boolean;
  dmarc: boolean;
  mx: boolean;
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

  constructor(
    private dkimService: DkimService,
    private cloudflare: CloudflarePrimitive,
    private config: ConfigService,
  ) {}

  private mailHostOf(domain: string): string {
    return `mail.${domain}`;
  }

  private spfOf(): string {
    // `mx` passes because the mail host's A record is written in the same
    // pass; softfail during warm-up.
    return 'v=spf1 mx ~all';
  }

  private dmarcOf(domain: string): string {
    return `v=DMARC1; p=quarantine; rua=mailto:dmarc@${domain}; pct=100`;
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
  async setupEmailDns(projectId: string, domain: string): Promise<EmailDnsSetupResult> {
    const dns = await this.cloudflare.getDnsProvider(projectId);
    if (!dns) throw new Error(`No Cloudflare connection for project ${projectId}.`);
    const zoneId = await dns.getZoneId(domain);
    if (!zoneId) throw new Error(`DNS zone for ${domain} not found.`);

    const mailHost = this.mailHostOf(domain);
    const spfRecord = this.spfOf();
    const dmarcRecord = this.dmarcOf(domain);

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

    return {
      dkim,
      mx,
      aRecord,
      spf,
      dmarc,
      dkimRecords,
      mxHost: mailHost,
      aRecordHost: mailHost,
      aRecordIp: serverIp || null,
      spfRecord,
      dmarcRecord,
    };
  }

  /**
   * Read-only recheck of the five record types, plus the truth the caller
   * needs to explain a failure: which MX host is actually there, and which
   * DKIM selectors Stalwart wants.
   */
  async verifyEmailDns(projectId: string, domain: string): Promise<EmailDnsVerification> {
    const mailHost = this.mailHostOf(domain);
    const empty: EmailDnsVerification = {
      dkim: false,
      spf: false,
      dmarc: false,
      mx: false,
      mxActualHost: null,
      dkimNames: [],
      unverifiable: true,
    };

    let liveDkim: ProviderDkimRecord[] = [];
    try {
      liveDkim = await this.dkimService.listDkimRecords(domain);
    } catch {
      // Stalwart unreachable: nothing can be judged.
      return { ...empty, unverifiable: true };
    }

    const dns = await this.cloudflare.getDnsProvider(projectId);
    if (!dns) return empty;
    const zoneId = await dns.getZoneId(domain);
    if (!zoneId) return empty;

    const [apexTxt, dmarcTxt, apexMx] = await Promise.all([
      dns.listRecords({ zoneId, name: domain, type: 'TXT' }),
      dns.listRecords({ zoneId, name: `_dmarc.${domain}`, type: 'TXT' }),
      dns.listRecords({ zoneId, name: domain, type: 'MX' }),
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

    return {
      dkim,
      spf: apexTxt.some((r) => r.content.startsWith('v=spf1')),
      dmarc: dmarcTxt.some((r) => r.content.startsWith('v=DMARC1')),
      mx: mxActualHost === mailHost,
      mxActualHost,
      dkimNames: liveDkim.map((r) => r.name),
      unverifiable: false,
    };
  }

  async verifyOwnership(projectId: string, domain: string, token: string): Promise<boolean> {
    const dns = await this.cloudflare.getDnsProvider(projectId);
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

  /** Apex SPF: replace only previous SPF records, never unrelated TXT. */
  private async ensureSpf(
    dns: DnsProvider,
    zoneId: string,
    domain: string,
    content: string,
    result: RecordWriteResult,
  ): Promise<void> {
    const existing = await dns.listRecords({ zoneId, name: domain, type: 'TXT' });
    const spf = existing.filter((r) => r.content.startsWith('v=spf1'));
    if (spf.some((r) => r.content === content)) return;
    for (const r of spf) {
      await dns.deleteRecord({ zoneId, recordId: r.id });
      result.removed.push(`SPF (${r.content})`);
    }
    await dns.createRecord({ zoneId, type: 'TXT', name: domain, content, ttl: 300 });
    result.written.push(content);
    this.logger.log(`SPF upserted on ${domain}`);
  }
}
