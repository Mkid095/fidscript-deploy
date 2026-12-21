import { CreateRecordOpts } from '@/modules/domains/providers/dns-provider.interface';

/**
 * Which services may own records on a domain, and what each one needs.
 *
 * This is the extension point the whole engine turns on: a service does not
 * write DNS by hand — it *declares* the records it requires, and the engine
 * discovers, reconciles, writes, snapshots and releases them the same way.
 * A new integration (Google Workspace, …) adds a declaration here; it never
 * builds its own create/delete logic.
 *
 * The platform is its own mail provider (`fidscript-email` — the self-hosted
 * Stalwart). It no longer routes any customer mail through Resend, so there
 * is no Resend requirement to declare: a customer's existing Resend records
 * are only *detected* (foreign-detector) so a takeover can explain what is
 * standing there, never written or requested.
 */

export type DnsServiceKey = 'website' | 'fidscript-email' | 'resend' | 'verification';

/** The ledger `managed_dns_records.source` value a record is tracked under. */
export type LedgerSource = 'deployment' | 'verification' | 'email' | 'manual' | 'wildcard';

export interface DnsRequirementContext {
  /** The full name the service rides on — `nextmavens.com`, or `shop.example.com`. */
  domain: string;
  /** True when `domain` is the zone's apex (two labels, not `www.`). */
  apexDomain: boolean;
  /** The project's published host — where the website CNAME points. */
  targetHost?: string;
  /** The platform's own address, for apex A / mail A. */
  serverIp: string;
  /** The live Stalwart DKIM selectors this domain signs with. */
  dkimRecords: Array<{ name: string; value: string }>;
  /** The DMARC policy the zone carries (`p=` value); `quarantine` when unset. */
  dmarcPolicy?: 'none' | 'quarantine' | 'reject';
  /** The DMARC aggregate-report mailbox (`rua=`); when unset, `dmarc@<domain>`. */
  dmarcRua?: string;
  /** The domain's BIMI logo URL; when set, the `_bimi` record is declared. */
  bimiLogoUrl?: string;
}

export interface DnsRequirement {
  service: DnsServiceKey;
  /** Read-only requirements are shown to the user and never written. */
  readOnly?: boolean;
  records: DesiredRecord[];
}

export interface DesiredRecord extends CreateRecordOpts {
  service: DnsServiceKey;
  source: LedgerSource;
  priority?: number;
  notes?: string;
}

function stripZone(name: string, domain: string): string {
  // Records are written against the full name the zone understands; callers
  // pass the domain and the service prefixes are relative to it.
  void domain;
  return name;
}

/** The website: route the name at the project's host and prove ownership. */
export function websiteRecords(ctx: DnsRequirementContext): DnsRequirement {
  const apex = ctx.apexDomain;
  const routing: DesiredRecord = apex
    ? { service: 'website', source: 'deployment', zoneId: '', type: 'A', name: ctx.domain, content: ctx.serverIp, ttl: 300, proxied: false, notes: 'A record for the apex domain.' }
    : {
        service: 'website',
        source: 'deployment',
        zoneId: '',
        type: 'CNAME',
        name: ctx.domain,
        content: ctx.targetHost ?? 'the project’s host',
        ttl: 300,
        proxied: false,
        notes: `Routes ${ctx.domain} to the project's host.`,
      };
  const verification: DesiredRecord = {
    service: 'verification',
    source: 'verification',
    zoneId: '',
    type: 'TXT',
    name: `_fidscript-verification.${ctx.domain}`,
    content: 'FIDScript verified',
    ttl: 300,
    notes: 'Proves the name is this project’s.',
  };
  return { service: 'website', records: [routing, verification] };
}

/**
 * Fidscript's own self-hosted mail: the records Stalwart rides on. The four
 * base records (A, MX, SPF, DMARC) plus one TXT per live Stalwart DKIM
 * selector; the `_bimi` record joins the set when the domain has a logo.
 */
export function fidscriptEmailRecords(ctx: DnsRequirementContext): DnsRequirement {
  const mailHost = `mail.${ctx.domain}`;
  // Authorize the outbound IP directly (`ip4`), not only via `mx`, so the
  // record stays correct even if the MX target moves. Soft-fail during warm-up.
  const spf = ctx.serverIp ? `v=spf1 mx ip4:${ctx.serverIp} ~all` : 'v=spf1 mx ~all';
  const dmarc = dmarcRecordValue(ctx.domain, ctx.dmarcPolicy, ctx.dmarcRua);
  const records: DesiredRecord[] = [
    { service: 'fidscript-email', source: 'email', zoneId: '', type: 'A', name: mailHost, content: ctx.serverIp, ttl: 300, notes: 'The MX target must resolve.' },
    { service: 'fidscript-email', source: 'email', zoneId: '', type: 'A', name: `imap.${ctx.domain}`, content: ctx.serverIp, ttl: 300, notes: 'The IMAP client host must resolve.' },
    { service: 'fidscript-email', source: 'email', zoneId: '', type: 'A', name: `smtp.${ctx.domain}`, content: ctx.serverIp, ttl: 300, notes: 'The SMTP client host must resolve.' },
    { service: 'fidscript-email', source: 'email', zoneId: '', type: 'MX', name: ctx.domain, content: mailHost, priority: 10, ttl: 300, notes: 'Inbound mail routes to the platform.' },
    { service: 'fidscript-email', source: 'email', zoneId: '', type: 'TXT', name: ctx.domain, content: spf, ttl: 300, notes: 'SPF authorises the mail host.' },
    { service: 'fidscript-email', source: 'email', zoneId: '', type: 'TXT', name: `_dmarc.${ctx.domain}`, content: dmarc, ttl: 300, notes: 'DMARC policy + reports.' },
  ];
  // Every live Stalwart selector the domain signs with (auto-rotated).
  for (const dkim of ctx.dkimRecords) {
    records.push({
      service: 'fidscript-email',
      source: 'email',
      zoneId: '',
      type: 'TXT',
      name: dkim.name,
      content: dkim.value,
      ttl: 300,
      notes: 'DKIM signing key.',
    });
  }
  // The brand's face in the inboxes that show it: the logo's public URL.
  if (ctx.bimiLogoUrl) {
    records.push({
      service: 'fidscript-email',
      source: 'email',
      zoneId: '',
      type: 'TXT',
      name: `_bimi.${ctx.domain}`,
      content: `v=BIMI1; l=${ctx.bimiLogoUrl}`,
      ttl: 300,
      notes: 'BIMI logo (the domain brand indicator).',
    });
  }
  return { service: 'fidscript-email', records };
}

/** The DMARC record value for a domain, at its chosen enforcement level. */
export function dmarcRecordValue(
  domain: string,
  policy: 'none' | 'quarantine' | 'reject' = 'quarantine',
  rua?: string,
): string {
  // `rua` may be centralised at a platform mailbox the operator provisions and
  // ingests (DMARC_RUA_MAILBOX); when unset it stays on the domain's own
  // `dmarc@` address.
  const ruaMailbox = rua ?? `dmarc@${domain}`;
  return `v=DMARC1; p=${policy}; rua=mailto:${ruaMailbox}; pct=100`;
}

export function requirementFor(service: DnsServiceKey, ctx: DnsRequirementContext): DnsRequirement {
  switch (service) {
    case 'website':
      return websiteRecords(ctx);
    case 'fidscript-email':
      return fidscriptEmailRecords(ctx);
    // 'resend' is a detection-only label: the platform never declares or
    // writes Resend records, so a requirement for it is unknown.
    case 'resend':
      return { service: 'resend', readOnly: true, records: [] };
    case 'verification':
      return { service: 'verification', records: [websiteRecords(ctx).records.find((r) => r.source === 'verification')!].filter(Boolean) };
  }
}

// The requirements the platform declares and offers. 'resend' is gone: the
// platform is its own mail provider (fidscript-email / Stalwart), and a
// customer's legacy Resend records are only detected, never requested.
export const ALL_SERVICES: DnsServiceKey[] = ['website', 'fidscript-email'];
