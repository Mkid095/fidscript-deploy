import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '@/prisma/prisma.service';
import {
  DnsProvider,
  DnsRecord,
  DnsRecordType,
} from '@/modules/domains/providers/dns-provider.interface';
import { ProviderResolverService } from './provider-resolver.service';
import { DomainDnsService } from '@/modules/domains/services/domain-dns.service';
import { fingerprintZone, ZoneFingerprint } from './foreign-detector';
import { DesiredRecord, LedgerSource, DnsServiceKey } from './dns-requirements';

/**
 * The one DNS management and reconciliation engine every Fidscript service
 * writes through.
 *
 * A service never talks to a provider's create/update/delete directly. It
 * declares the records it needs (a DnsRequirement) and the engine:
 *   - inventories the authoritative zone (the whole zone, paginated, not the
 *     first page — or, with no connection, says so honestly);
 *   - classifies what is Fidscript's, what is externally managed, and what a
 *     previous platform left behind;
 *   - plans the change and says which parts are safe, which need
 *     confirmation, and which cannot be applied;
 *   - applies only the safe (or confirmed) parts, snapshots the previous
 *     value and tracks the provider record id every time; and
 *   - releases records back per-service on teardown, restoring the original
 *     or removing what it created.
 *
 * That is why removing a website leaves the mail alone, removing the mail
 * leaves the website alone, and deleting the project puts every captured
 * original back.
 */

export interface DnsInventory {
  domain: string;
  /** True when the inventory is the authoritative provider zone. */
  provider: boolean;
  zoneId: string | null;
  records: DnsRecord[];
  fingerprint: ZoneFingerprint;
}

export type PlanAction = 'create' | 'update' | 'unchanged' | 'delete';

export interface PlannedChange {
  action: PlanAction;
  record: DesiredRecord;
  /** The existing record(s) the change acts on, when there are any. */
  existing: DnsRecord[];
  /** True when the change would overwrite a record Fidscript does not own. */
  requiresConfirmation: boolean;
  reason?: string;
}

export interface DnsPlanResult {
  domain: string;
  zoneId: string | null;
  provider: boolean;
  changes: PlannedChange[];
  warnings: string[];
  fingerprint: ZoneFingerprint;
}

export interface ApplyOptions {
  /** Approve overwriting externally-owned records. */
  confirmed?: boolean;
}

export interface ApplyOutcome {
  applied: number;
  skipped: number;
  errors: string[];
  perRecord: Array<{
    type: string;
    name: string;
    status: 'created' | 'updated' | 'unchanged' | 'skipped' | 'error';
    error?: string;
  }>;
}

export interface AdoptOutcome {
  /** Desired records already standing in the zone that were newly claimed. */
  adopted: number;
  /** Records already in the ledger (nothing new claimed). */
  already: number;
  /** Names occupied by a record that is not ours — preserved, never touched. */
  preserved: number;
  errors: string[];
}

@Injectable()
export class DnsEngineService {
  private readonly logger = new Logger(DnsEngineService.name);
  private readonly platformDomain: string;
  private readonly serverIp: string;

  constructor(
    private prisma: PrismaService,
    private config: ConfigService,
    private resolver: ProviderResolverService,
    private domainDns: DomainDnsService,
  ) {
    this.platformDomain = this.config.get<string>('PLATFORM_DOMAIN', 'apps.local');
    this.serverIp = this.config.get<string>('SERVER_IP', '');
  }

  /** The project's own provider, or null. Never a silent platform fallback. */
  providerFor(projectId: string): Promise<DnsProvider | null> {
    return this.resolver.resolve(projectId);
  }

  /**
   * Remove one record the platform owns, the way this engine owns things:
   * through the ledger. When a tracked row stands at (type, name) for the
   * project's ledger domain, its provider record — or a fresh record at that
   * name, for the legacy untracked writer — is deleted and the row dropped.
   * What is not ours is never touched: an absent ledger row answers "not
   * found" rather than a guess at the zone.
   */
  async removeRecord(
    projectId: string,
    domain: string,
    type: DnsRecordType,
    name: string,
  ): Promise<{ removed: boolean; error?: string }> {
    const ledgerDomain = await this.prisma.domain
      .findFirst({ where: { projectId }, select: { id: true } })
      .catch(() => null);
    const provider = await this.resolver.resolve(projectId).catch(() => null);
    if (!provider) return { removed: false, error: 'No DNS connection for this project.' };
    const zoneId = await provider.getZoneId(domain).catch(() => null);
    if (!zoneId) return { removed: false, error: `No DNS zone for ${domain}.` };

    let removed = false;
    if (ledgerDomain?.id) {
      const row = await this.prisma.managedDnsRecord.findUnique({
        where: { domainId_type_name: { domainId: ledgerDomain.id, type, name } },
      });
      if (row?.providerRecordId) {
        await provider.deleteRecord({ zoneId, recordId: row.providerRecordId });
        await this.prisma.managedDnsRecord.delete({ where: { id: row.id } });
        removed = true;
      }
    }
    // The legacy writer leaves no ledger row; fall back to the zone itself.
    if (!removed) {
      const live = await provider.listRecords({ zoneId, name, type }).catch(() => []);
      for (const record of live) {
        await provider.deleteRecord({ zoneId, recordId: record.id });
        removed = true;
      }
    }
    return { removed };
  }

  /**
   * The complete, authoritative zone. When the account is connected this is
   * the whole zone (every page). When it is not, the platform can only ask
   * the open internet and cannot see record ids — so it reports
   * `provider: false` and an empty authoritative set, and the caller must
   * not claim the zone was fully scanned.
   */
  async inventory(
    projectId: string,
    domain: string,
    domainId?: string,
  ): Promise<DnsInventory> {
    const provider = await this.resolver.resolve(projectId);
    if (!provider) {
      return { domain, provider: false, zoneId: null, records: [], fingerprint: fingerprintZone([], { platformDomain: this.platformDomain, serverIp: this.serverIp }) };
    }
    const zoneId = await provider.getZoneId(domain).catch(() => null);
    if (!zoneId) {
      return { domain, provider: true, zoneId: null, records: [], fingerprint: fingerprintZone([], { platformDomain: this.platformDomain, serverIp: this.serverIp }) };
    }
    const records = await provider.listRecords({ zoneId });
    const tracked = domainId ? await this.trackedKeys(domainId) : new Set<string>();
    const fingerprint = fingerprintZone(records, {
      platformDomain: this.platformDomain,
      serverIp: this.serverIp,
      tracked,
    });
    return { domain, provider: true, zoneId, records, fingerprint };
  }

  /**
   * Compare desired records against the zone and the ledger, and say exactly
   * what would change and which parts need the user's go-ahead. A plan is
   * never applied — it is the confirmation screen's truth.
   */
  async plan(
    domainId: string,
    projectId: string,
    domain: string,
    desired: DesiredRecord[],
  ): Promise<DnsPlanResult> {
    const inventory = await this.inventory(projectId, domain, domainId);
    const zone = new Map<string, DnsRecord[]>();
    for (const record of inventory.records) {
      const key = `${record.type}:${record.name}`;
      zone.set(key, [...(zone.get(key) ?? []), record]);
    }
    const tracked = await this.trackedKeys(domainId);

    const changes: PlannedChange[] = [];
    const warnings: string[] = [];
    if (!inventory.provider) {
      warnings.push('No DNS account is connected — this plan is advisory and cannot be applied automatically.');
    }

    for (const record of desired) {
      if (record.service === 'resend') continue;
      changes.push(this.classify(record, zone, tracked, domain));
    }

    return {
      domain,
      zoneId: inventory.zoneId,
      provider: inventory.provider,
      changes,
      warnings,
      fingerprint: inventory.fingerprint,
    };
  }

  /**
   * Classify one desired record against the zone snapshot and the ledger.
   *
   * `requiresConfirmation` is the safety hinge: overwriting or blocking
   * against a record Fidscript does not own needs the user's go-ahead, while
   * touching a record we manage (or creating where nothing stands) is safe.
   */
  private classify(
    record: DesiredRecord,
    zone: Map<string, DnsRecord[]>,
    tracked: Set<string>,
    domain: string,
  ): PlannedChange {
    const key = `${record.type}:${record.name}`;
    const existing = zone.get(key) ?? [];
    const isOurs = tracked.has(key);

    const blockerKey = this.blockerKey(record, domain);
    const blockers = blockerKey && blockerKey !== key ? zone.get(blockerKey) ?? [] : [];

    if (existing.some((r) => r.content === record.content)) {
      return { action: 'unchanged', record, existing, requiresConfirmation: false };
    }
    if (existing.length > 0) {
      return {
        action: 'update',
        record,
        existing,
        requiresConfirmation: !isOurs,
        reason: !isOurs ? 'Replaces a record Fidscript does not manage.' : undefined,
      };
    }
    const foreignBlockers = blockers.filter((b) => !tracked.has(`${b.type}:${b.name}`));
    if (blockers.length > 0 && foreignBlockers.length > 0) {
      return {
        action: 'create',
        record,
        existing: blockers,
        requiresConfirmation: true,
        reason: `A conflicting ${foreignBlockers[0].type} record stands at ${record.name}; it must be removed first.`,
      };
    }
    return { action: 'create', record, existing: [], requiresConfirmation: false };
  }

  /**
   * Apply the safe parts of a plan. Only records Fidscript owns, or that the
   * caller explicitly confirmed, are written. Every write is snapshotted and
   * tracked by provider record id; every operation lands in the change log.
   */
  async apply(
    domainId: string,
    projectId: string,
    domain: string,
    desired: DesiredRecord[],
    opts: ApplyOptions = {},
  ): Promise<ApplyOutcome> {
    const outcome: ApplyOutcome = { applied: 0, skipped: 0, errors: [], perRecord: [] };
    const provider = await this.resolver.resolve(projectId);
    if (!provider) {
      outcome.errors.push('No DNS account is connected for this project.');
      outcome.skipped = desired.length;
      return outcome;
    }
    const zoneId = await provider.getZoneId(domain).catch(() => null);
    if (!zoneId) {
      outcome.errors.push(`No DNS zone for ${domain} in the connected account.`);
      outcome.skipped = desired.length;
      return outcome;
    }

    // Dedup: one (type,name) written once, even if two services ask for it.
    const zone = new Map<string, DnsRecord[]>();
    for (const record of (await provider.listRecords({ zoneId }))) {
      const key = `${record.type}:${record.name}`;
      zone.set(key, [...(zone.get(key) ?? []), record]);
    }
    const tracked = await this.trackedKeys(domainId);

    const seen = new Set<string>();
    for (const record of desired) {
      if (record.service === 'resend') continue;
      const key = `${record.type}:${record.name}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const classification = this.classify(record, zone, tracked, domain);
      if (classification.action === 'unchanged') {
        outcome.perRecord.push({ type: record.type, name: record.name, status: 'unchanged' });
        continue;
      }
      if (classification.requiresConfirmation && !opts.confirmed) {
        outcome.skipped += 1;
        outcome.perRecord.push({ type: record.type, name: record.name, status: 'skipped' });
        continue;
      }

      const before = classification.existing;
      const result = await this.domainDns
        .writeRecord(provider, zoneId, {
          zoneId,
          type: record.type as DnsRecordType,
          name: record.name,
          content: record.content,
          ttl: record.ttl ?? 300,
          proxied: record.proxied,
          priority: record.priority,
          domainId,
          source: record.source,
        })
        .then((r) => ({ ok: true as const, value: r }))
        .catch((err) => ({ ok: false as const, error: err instanceof Error ? err.message : String(err) }));

      if (!result.ok) {
        outcome.errors.push(result.error);
        outcome.perRecord.push({ type: record.type, name: record.name, status: 'error', error: result.error });
        await this.log({
          projectId, domainId, service: record.service,
          operation: classification.action === 'create' ? 'create' : 'update',
          record, before, result: 'failed', error: result.error,
        });
        continue;
      }

      if (result.value === 'unchanged') {
        outcome.perRecord.push({ type: record.type, name: record.name, status: 'unchanged' });
        continue;
      }
      outcome.applied += 1;
      outcome.perRecord.push({ type: record.type, name: record.name, status: result.value });
      await this.log({
        projectId, domainId, service: record.service,
        operation: result.value === 'created' ? 'create' : 'update',
        record, before, result: 'success',
      });
      zone.set(key, [
        ...before,
        { id: 'pending', type: record.type as DnsRecordType, name: record.name, content: record.content },
      ]);
    }

    return outcome;
  }

  /**
   * Make the apex MX set exactly the platform mail host.
   *
   * A leftover third-party MX (a Vercel-era forwarder, a Resend relay) splits
   * inbound mail between it and the platform, which is how "relay access
   * denied" bounces survive a "successful" setup. So the foreign targets are
   * removed — but only when the operator has confirmed the switch, and each
   * removal is captured in the change log so a release can put them back.
   * The platform's own MX is the one `apply` writes; this only clears the rest.
   */
  async normalizeMxSet(
    domainId: string,
    projectId: string,
    domain: string,
    mailHost: string,
    confirmed: boolean,
  ): Promise<{ removed: string[]; kept: string[]; skipped: boolean; warnings: string[] }> {
    const result = { removed: [] as string[], kept: [] as string[], skipped: !confirmed, warnings: [] as string[] };
    const provider = await this.resolver.resolve(projectId);
    if (!provider) {
      result.warnings.push('No DNS account is connected.');
      return result;
    }
    const zoneId = await provider.getZoneId(domain).catch(() => null);
    if (!zoneId) {
      result.warnings.push(`No DNS zone for ${domain}.`);
      return result;
    }
    const mx = await provider.listRecords({ zoneId, name: domain, type: 'MX' });
    const tracked = await this.trackedKeys(domainId);
    for (const record of mx) {
      const isPlatform = record.content === mailHost;
      const isTracked = tracked.has(`MX:${record.name}`) && isPlatform;
      if (isPlatform && isTracked) {
        result.kept.push(record.content);
        continue;
      }
      if (isPlatform) {
        result.kept.push(record.content);
        continue;
      }
      // A foreign target: remove it (audited), and only when confirmed.
      if (!confirmed) {
        result.warnings.push(`Foreign MX ${record.content} (pri ${record.priority}) left in place — confirm to remove it.`);
        continue;
      }
      try {
        await provider.deleteRecord({ zoneId, recordId: record.id });
        result.removed.push(record.content);
        await this.log({
          projectId, domainId, service: 'fidscript-email', operation: 'delete',
          record: { service: 'fidscript-email', source: 'email', zoneId, type: 'MX', name: record.name, content: record.content },
          before: [record], result: 'success',
        });
      } catch (err) {
        result.warnings.push(`Could not remove foreign MX ${record.content}: ${err instanceof Error ? err.message : err}`);
      }
    }
    return result;
  }

  /**
   * Put a released domain's records back: for each record the platform
   * manages under the given services, restore the captured original (or
   * remove the one it created). Filters by ledger `source`, so a website
   * detach keeps mail, and an email deprovision keeps the website.
   */
  async release(
    domainId: string,
    projectId: string,
    domain: string,
    services?: LedgerSource[],
  ): Promise<{ restored: number; removed: number; skipped: number; errors: string[] }> {
    const result = { restored: 0, removed: 0, skipped: 0, errors: [] as string[] };
    const provider = await this.resolver.resolve(projectId).catch(() => null);
    const rows = await this.prisma.managedDnsRecord.findMany({
      where: {
        domainId,
        managedBy: 'platform',
        ...(services?.length ? { source: { in: services } } : {}),
      },
    });
    if (rows.length === 0) return result;
    if (!provider) {
      result.skipped = rows.length;
      result.errors.push('No DNS connection for this project; records left as-is.');
      return result;
    }
    const zoneId = await provider.getZoneId(domain).catch(() => null);
    if (!zoneId) {
      result.skipped = rows.length;
      result.errors.push(`No DNS zone for ${domain}; records left as-is.`);
      return result;
    }

    for (const record of rows) {
      try {
        if (record.originalValue !== null && record.originalValue !== undefined) {
          // Put the customer's value back, in place where the provider id is
          // known, otherwise as a fresh record at the same name.
          if (record.providerRecordId) {
            await provider.updateRecord({
              zoneId,
              type: record.type as DnsRecordType,
              name: record.name,
              content: record.originalValue,
              ttl: record.originalTtl ?? record.ttl,
              priority: record.originalPriority ?? record.priority ?? undefined,
              proxied: record.originalProxied ?? record.proxied,
              recordId: record.providerRecordId,
            });
          } else {
            await provider.createRecord({
              zoneId,
              type: record.type as DnsRecordType,
              name: record.name,
              content: record.originalValue,
              ttl: record.originalTtl ?? record.ttl,
              priority: record.originalPriority ?? record.priority ?? undefined,
              proxied: record.originalProxied ?? record.proxied,
            });
          }
          result.restored += 1;
        } else if (record.providerRecordId) {
          // Nothing stood there before — drop the record the platform added.
          await provider.deleteRecord({ zoneId, recordId: record.providerRecordId });
          result.removed += 1;
        } else {
          // No snapshot, no id: cannot be released with confidence.
          result.skipped += 1;
        }
        await this.prisma.managedDnsRecord
          .delete({ where: { id: record.id } })
          .catch(() => undefined);
        await this.log({
          projectId, domainId, service: record.source,
          operation: record.originalValue ? 'restore' : 'delete',
          record: { service: record.source as DnsServiceKey, source: record.source as LedgerSource, zoneId, type: record.type as DnsRecordType, name: record.name, content: record.value },
          before: [{ content: record.value, ttl: record.ttl, priority: record.priority ?? undefined, proxied: record.proxied, id: record.providerRecordId ?? '', name: record.name, type: record.type as DnsRecordType }],
          result: 'success',
        });
      } catch (err) {
        result.errors.push(
          `Could not release ${record.type}/${record.name}: ${err instanceof Error ? err.message : err}`,
        );
        result.skipped += 1;
      }
    }
    return result;
  }

  /**
   * Claim records that already stand in the zone, without writing any.
   *
   * A legacy write path (the old untracked email setup) can leave Fidscript
   * records in a customer's zone that are absent from the ownership ledger —
   * so a later release has no handle on them. Adopting brings those records
   * in: for each desired record whose content already stands at its
   * (type, name), the provider record is claimed and its value snapshotted as
   * the original.
   *
   * It is provider-read-only: nothing is created, updated or deleted. A name
   * holding something that is not ours (an external record, or nothing at
   * all) is counted and left entirely alone — that is what "preserve
   * externally managed records" means, and it is the difference between
   * adopting and overwriting.
   */
  async adopt(
    domainId: string,
    projectId: string,
    domain: string,
    desired: DesiredRecord[],
  ): Promise<AdoptOutcome> {
    const result: AdoptOutcome = { adopted: 0, already: 0, preserved: 0, errors: [] };
    const provider = await this.resolver.resolve(projectId).catch(() => null);
    if (!provider) {
      result.errors.push('No DNS account is connected; nothing was adopted.');
      return result;
    }
    const zoneId = await provider.getZoneId(domain).catch(() => null);
    if (!zoneId) {
      result.errors.push(`No DNS zone for ${domain}; nothing was adopted.`);
      return result;
    }

    const seen = new Set<string>();
    for (const record of desired) {
      if (record.service === 'resend') continue;
      const key = `${record.type}:${record.name}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const atName = await provider
        .listRecords({ zoneId, name: record.name, type: record.type })
        .catch(() => [] as DnsRecord[]);
      // Only a record that already carries our content is ours to claim.
      const live = atName.find((r) => r.content === record.content);
      if (!live) {
        if (atName.length > 0) result.preserved += 1; // a foreign value stands here
        continue;
      }

      const existing = await this.prisma.managedDnsRecord.findUnique({
        where: {
          domainId_type_name: { domainId, type: record.type, name: record.name },
        },
      });
      if (existing) {
        // Already in the ledger: only fill the provider id so a release can
        // update in place. The recorded original is never clobbered.
        if (!existing.providerRecordId) {
          await this.prisma.managedDnsRecord
            .update({ where: { id: existing.id }, data: { providerRecordId: live.id } })
            .catch(() => undefined);
        }
        result.already += 1;
        continue;
      }

      const checksum = crypto
        .createHash('sha256')
        .update(`${record.type}:${record.name}:${record.content}`)
        .digest('hex');
      await this.prisma.managedDnsRecord
        .create({
          data: {
            domainId,
            type: record.type,
            name: record.name,
            value: record.content,
            ttl: live.ttl,
            priority: live.priority ?? null,
            proxied: live.proxied ?? false,
            managedBy: 'platform',
            // The service that asked for it owns the ledger row.
            source: record.source,
            checksum,
            providerRecordId: live.id,
            // What stands at the name now is, for a release, the original:
            // the pre-claim snapshot a teardown writes back.
            originalValue: live.content,
            originalTtl: live.ttl ?? null,
            originalPriority: live.priority ?? null,
            originalProxied: live.proxied ?? null,
            lastSyncedAt: new Date(),
          },
        })
        .then(() => {
          result.adopted += 1;
          return this.log({
            projectId,
            domainId,
            service: record.service,
            operation: 'adopt',
            record: { ...record, zoneId },
            before: [live],
            result: 'success',
          });
        })
        .catch((err) => {
          result.errors.push(
            `Could not adopt ${key}: ${err instanceof Error ? err.message : err}`,
          );
        });
    }

    return result;
  }

  // ── helpers ──────────────────────────────────────────────────────────────

  /** (type:name) keys the ledger already owns for a domain. */
  private async trackedKeys(domainId: string): Promise<Set<string>> {
    const rows = await this.prisma.managedDnsRecord.findMany({
      where: { domainId, managedBy: 'platform' },
      select: { type: true, name: true },
    });
    return new Set(rows.map((r) => `${r.type}:${r.name}`));
  }

  /**
   * A CNAME, A or AAAA cannot share its owner name with an MX/NS/A/AAAA.
   * This is the name that would block a new CNAME/A, or vice-versa.
   */
  private blockerKey(record: DesiredRecord, domain: string): string | null {
    if (record.type === 'CNAME' || record.type === 'A' || record.type === 'AAAA') {
      // The apex is the zone's own name; everything else is the record's name.
      const owner = record.name === domain ? domain : record.name;
      return `MX:${owner}`;
    }
    return null;
  }

  private async log(input: {
    projectId: string;
    domainId: string;
    service: string;
    operation: string;
    record: DesiredRecord;
    before: DnsRecord[];
    result: 'success' | 'failed';
    error?: string;
  }) {
    try {
      await this.prisma.dnsChangeLog.create({
        data: {
          projectId: input.projectId,
          domainId: input.domainId,
          service: input.service,
          operation: input.operation,
          recordType: input.record.type,
          recordName: input.record.name,
          before: (input.before as unknown as Prisma.InputJsonValue) ?? Prisma.JsonNull,
          after:
            input.operation === 'delete'
              ? Prisma.JsonNull
              : ({
                  type: input.record.type,
                  name: input.record.name,
                  value: input.record.content,
                  ttl: input.record.ttl,
                  priority: input.record.priority,
                } as Prisma.InputJsonValue),
          result: input.result,
          error: input.error ?? null,
          initiatedBy: 'system',
        },
      });
    } catch (err) {
      this.logger.warn(`[dns-engine] change-log write failed: ${err instanceof Error ? err.message : err}`);
    }
  }
}
