import { Injectable, Logger } from '@nestjs/common';
import axios, { AxiosInstance } from 'axios';
import {
  DnsProvider,
  DnsRecord,
  DnsRecordType,
  ZoneInfo,
  CreateRecordOpts,
  SyncResult,
  ImportResult,
  DnsPlan,
} from '@/modules/domains/providers/dns-provider.interface';

/**
 * ProjectCloudflareProvider — DnsProvider bound to a single project's
 * Cloudflare OAuth token. Different from `CloudflareDnsProvider` which
 * reads the platform-level `CLOUDFLARE_API_TOKEN_FILE` at boot.
 */
@Injectable()
export class ProjectCloudflareProvider implements DnsProvider {
  readonly name = 'project-cloudflare';
  private readonly logger = new Logger(ProjectCloudflareProvider.name);
  private readonly client: AxiosInstance;
  private readonly zoneIdHint: string | undefined;
  private zoneIdCache = new Map<string, string>();

  constructor(token: string, zoneIdHint?: string) {
    this.client = axios.create({
      baseURL: 'https://api.cloudflare.com/client/v4',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      timeout: 15_000,
    });
    this.zoneIdHint = zoneIdHint;
  }

  /**
   * The zone a domain lives in.
   *
   * A zone is the registrable domain — `fidscript.com` — and the domain
   * may be a name inside it (`app.fidscript.com`). So the labels are
   * walked up until one of them is a zone the account actually has.
   */
  private async resolveZoneId(domain: string): Promise<string> {
    if (this.zoneIdHint) return this.zoneIdHint;
    const cached = this.zoneIdCache.get(domain);
    if (cached) return cached;

    const labels = domain.split('.');
    for (let i = 0; i < labels.length - 1; i++) {
      const name = labels.slice(i).join('.');
      const res = await this.client.get('/zones', { params: { name, per_page: 50 } });
      const zones = res.data?.result as Array<{ id: string; name: string }> | undefined;
      const match = zones?.find((zone) => zone.name === name);
      if (match) {
        this.zoneIdCache.set(domain, match.id);
        return match.id;
      }
    }

    throw new Error(`No Cloudflare zone found for ${domain}`);
  }

  async getZoneId(domain: string): Promise<string | null> {
    try {
      return await this.resolveZoneId(domain);
    } catch {
      return null;
    }
  }

  async createRecord(opts: CreateRecordOpts): Promise<DnsRecord> {
    // The zone is given — the caller's zone, which was resolved by walking
    // the labels up. Guessing it from the record's last two labels gets
    // `example.co.ke` wrong (it would guess `co.ke`).
    const zoneId = opts.zoneId || (await this.resolveZoneId(opts.name));
    const { zoneId: _ignored, ...body } = opts;
    const res = await this.client.post(`/zones/${zoneId}/dns_records`, body);
    if (!res.data?.success) {
      throw new Error(`Cloudflare createRecord failed: ${JSON.stringify(res.data?.errors)}`);
    }
    return res.data.result as DnsRecord;
  }

  async updateRecord(opts: { zoneId: string; recordId: string; type: DnsRecordType; name: string; content: string; ttl?: number; priority?: number; proxied?: boolean }): Promise<void> {
    const res = await this.client.put(`/zones/${opts.zoneId}/dns_records/${opts.recordId}`, opts);
    if (!res.data?.success) {
      throw new Error(`Cloudflare updateRecord failed: ${JSON.stringify(res.data?.errors)}`);
    }
  }

  async deleteRecord(input: { zoneId: string; recordId: string }): Promise<void> {
    const res = await this.client.delete(`/zones/${input.zoneId}/dns_records/${input.recordId}`);
    if (!res.data?.success) {
      throw new Error(`Cloudflare deleteRecord failed: ${JSON.stringify(res.data?.errors)}`);
    }
  }

  async listRecords(opts: { zoneId: string; name?: string; type?: DnsRecordType }): Promise<DnsRecord[]> {
    // Cloudflare paginates `/dns_records` (~20/page by default). A zone can
    // hold well more than one page, so "list the zone" must walk every page
    // or an inventory is silently truncated and reconciliation is wrong.
    return this.listAll(opts.zoneId, {
      ...(opts.name ? { name: opts.name } : {}),
      ...(opts.type ? { type: opts.type } : {}),
    });
  }

  /**
   * Every record in a zone, not just the first page.
   *
   * Cloudflare's `/dns_records` returns at most one page per call; the zone
   * is complete only when the collected count reaches `result_info.total_count`
   * (or a short page ends the walk). This is what a real inventory — and the
   * pre-write snapshot the reconciliation engine depends on — is built from.
   */
  private async listAll(
    zoneId: string,
    params: Record<string, string | number> = {},
  ): Promise<DnsRecord[]> {
    const perPage = 100;
    let page = 1;
    const all: DnsRecord[] = [];
    for (;;) {
      const res = await this.client.get(`/zones/${zoneId}/dns_records`, {
        params: { per_page: perPage, page, ...params },
      });
      const items = (res.data?.result as DnsRecord[]) ?? [];
      all.push(...items);
      const total = res.data?.result_info?.total_count ?? 0;
      // A short page (fewer than per_page) or reaching the total ends the walk.
      if (items.length < perPage || (total > 0 && all.length >= total)) break;
      page += 1;
      if (page > 200) break; // hard cap: 20_000 records per zone
    }
    return all;
  }

  async detectZone(domain: string): Promise<ZoneInfo | null> {
    const zoneId = await this.getZoneId(domain);
    if (!zoneId) return null;
    const res = await this.client.get(`/zones/${zoneId}`);
    return res.data?.result as ZoneInfo;
  }

  async verifyRecord(opts: { zoneId: string; name: string; type: DnsRecordType; expectedContent: string; allowProxy?: boolean }): Promise<boolean> {
    const records = await this.listRecords({ zoneId: opts.zoneId, name: opts.name, type: opts.type });
    if (records.some((r) => r.content === opts.expectedContent)) return true;
    // A proxied record answers for the platform's edge: when allowed, any
    // record standing at that name is "the platform is here".
    if (opts.allowProxy && records.length > 0) return true;
    return false;
  }

  async importZone(domain: string): Promise<ImportResult> {
    const zoneId = await this.getZoneId(domain);
    if (!zoneId) {
      return { imported: 0, warnings: [`No Cloudflare zone found for ${domain}`], records: [] };
    }
    // The complete, paginated zone — the snapshot the engine reconciles
    // against before writing anything, so it never destroys a record it
    // has not seen.
    const records = await this.listAll(zoneId);
    return { imported: records.length, warnings: [], records };
  }
  async syncZone(_domainId: string): Promise<SyncResult> {
    return { created: 0, updated: 0, deleted: 0, warnings: ['syncZone not supported on ProjectCloudflareProvider'] };
  }
  async planZone(_domainId: string): Promise<DnsPlan> {
    return { create: [], update: [], delete: [], warnings: [] };
  }
  async createPlatformSubdomain(_subdomain: string): Promise<DnsRecord> {
    throw new Error('createPlatformSubdomain is platform-level; not project-scoped.');
  }
  async deletePlatformSubdomain(_subdomain: string): Promise<void> {
    throw new Error('deletePlatformSubdomain is platform-level; not project-scoped.');
  }
}
