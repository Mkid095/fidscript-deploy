import { NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/require';
import { admin } from '@/lib/stalwart/admin';
import { mailClientBaseDomain } from '@/lib/env';

/**
 * The DNS reference for a mail domain, admin-only.
 *
 *   GET /api/admin/dns-records            — every known domain
 *   GET /api/admin/dns-records?domain=x   — one domain
 *
 * These are the *expected* records: what the admin should publish at the
 * DNS provider so that MX, SPF, DKIM and DMARC hold. Publishing is a
 * provider-side act the app cannot do for them; the Mail health page is
 * what verifies, live, that the published records answer. A DKIM selector
 * that is still a template (a name with braces in it) is reported as such
 * rather than turned into a false concrete record.
 */

export interface DnsRecord {
  type: string;
  host: string;
  value: string;
  note?: string;
}

export interface DomainRecords {
  name: string;
  hasDnsZone: boolean;
  dkimSelectors: string[];
  records: DnsRecord[];
}

export async function GET(request: Request) {
  const context = await requireAdmin(request);
  if (!context) {
    return NextResponse.json({ error: 'Admin sign-in required.' }, { status: 401 });
  }

  const only = new URL(request.url).searchParams.get('domain');
  let domains: Array<{ name: string; dkimSelectors: string[]; hasDnsZone: boolean }> =
    await admin.listDomains();
  if (only) domains = domains.filter((d) => d.name === only);

  // Where mail arrives: each domain's own `mail.<domain>` host is the MX
  // target and the relay's reverse-lookup identity for the SPF include.
  const publicIp = process.env.WEBMAIL_PUBLIC_IP?.trim() || '';

  const out: DomainRecords[] = domains.map((domain) => {
    const mailHost = `mail.${domain.name}`;
    const records: DnsRecord[] = [
      {
        type: 'MX',
        host: '@',
        value: `10 ${mailHost}`,
        note: 'Priority 10, pointing at the mail host. Mail for the domain arrives here.',
      },
      {
        type: 'TXT',
        host: '@',
        value: publicIp
          ? `v=spf1 mx ip4:${publicIp} -all`
          : 'v=spf1 mx -all',
        note: 'SPF: the mail host (and the relay IP, when it has one) is the only thing allowed to send. -all rejects everything else.',
      },
      {
        type: 'TXT',
        host: '_dmarc',
        value: `v=DMARC1; p=none; rua=mailto:postmaster@${domain.name}`,
        note: 'DMARC, starting at p=none with aggregate reports. Read the reports, then tighten to quarantine.',
      },
      {
        type: 'PTR',
        host: publicIp || 'the relay IP',
        value: mailHost,
        note: 'Set at the hosting provider, not in the DNS zone: the relay IP must reverse-lookup to the mail host and forward-confirm.',
      },
    ];

    // One DKIM CNAME per concrete selector. Stalwart's generated zone
    // keeps the keys under _dkim; the published record is the CNAME from
    // the _domainkey name to it.
    for (const selector of domain.dkimSelectors) {
      const name = selector.toLowerCase();
      if (name.includes('{')) {
        records.push({
          type: 'CNAME',
          host: '<selector>._domainkey',
          value: '<selector>._dkim.' + domain.name,
          note: `The DKIM policy names only a selector template ("${selector}"), not a concrete selector. Confirm the published selector name and publish one CNAME per selector.`,
        });
      } else {
        records.push({
          type: 'CNAME',
          host: `${name}._domainkey`,
          value: `${name}._dkim.${domain.name}`,
          note: domain.hasDnsZone
            ? `DKIM for the ${name} selector — the generated zone keeps the key; this CNAME publishes it.`
            : `DKIM for the ${name} selector. No generated zone on this domain: publish the key as a TXT record at ${name}._domainkey instead.`,
        });
      }
    }

    return {
      name: domain.name,
      hasDnsZone: domain.hasDnsZone,
      dkimSelectors: domain.dkimSelectors,
      records,
    };
  });

  const baseDomain = mailClientBaseDomain();
  return NextResponse.json({
    domains: out,
    // The platform-level mail host, for display: `mail.<base>` when the
    // deployment names one. Per-domain values live in each record above.
    mailHost: baseDomain ? `mail.${baseDomain}` : '',
    publicIp: publicIp || null,
  });
}
