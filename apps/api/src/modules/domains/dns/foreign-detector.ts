import { DnsRecord } from '@/modules/domains/providers/dns-provider.interface';

/**
 * What stood in the zone before Fidscript got here.
 *
 * The engine must never delete a record it did not put there — but it also
 * must be able to say *what* a previous platform left behind, so the console
 * can explain "your site was on Vercel, your mail was on Resend" and so a
 * release knows what to put back. This classifies the foreign records; it
 * does not write anything.
 */

export const OWN_PLATFORM_HINTS = [
  '.apps.', // legacy published host: {slug}.apps.{platform}
  'mail.', // the platform's mail hosts
];

export function isOursTarget(content: string, platformDomain: string): boolean {
  const c = content.toLowerCase();
  const platform = platformDomain.toLowerCase();
  // Points at the platform's own host — the current first-level
  // `{slug}.{platform}`, the legacy `{slug}.apps.{platform}`, or a mail host.
  return (
    c.includes(`.apps.${platform}`) ||
    c.endsWith(`.${platform}`) ||
    c.includes('mail.')
  );
}

/** CNAME targets that say "this site used to live over there." */
const CNAME_VENDOR_PATTERNS: Array<[RegExp, string]> = [
  [/\.(vercel|vercel-dns)\.app$/, 'vercel'],
  [/\.(netlify|netlify-dns)\.(app|com)$/, 'netlify'],
  [/\.(herokuapp|herokushop)\.com$/, 'heroku'],
  [/\.(fly\.dev|fly\.io)$/, 'fly-io'],
  [/\.(github\.io|githubuser\.content\.github\.com)$/, 'github-pages'],
  [/\.(cloudfront\.net|amazonaws\.com)$/, 'aws'],
  [/\.(pag\.cloud)$/, 'pag'],
  [/\.(render\.com|onrender\.com)$/, 'render'],
];

/** Apex MX / SPF / DKIM hosts that say "mail ran on this vendor." */
const MX_VENDOR_PATTERNS: Array<[RegExp, string]> = [
  [/\b(resend\._domainkey|_spf\.mx\.resend\.com|resend\.com)\b/i, 'resend'],
  [/\b(sendgrid\.net|\.sendgrid)\b/i, 'sendgrid'],
  [/\b(amazonses\.com|\.amazonaws\.com)\b/i, 'ses'],
  [/\b(mailgun\.org)\b/i, 'mailgun'],
  [/\b(googlemail\.com|google\.com)\b/i, 'google-workspace'],
  [/\b(outlook|office365|microsoft|msn)\.com\b/i, 'microsoft-365'],
  [/\bzoho\.com\b/i, 'zoho'],
];

function vendorForCname(content: string): string | undefined {
  const c = content.toLowerCase();
  for (const [re, vendor] of CNAME_VENDOR_PATTERNS) if (re.test(c)) return vendor;
  return undefined;
}

function vendorForMail(content: string): string | undefined {
  for (const [re, vendor] of MX_VENDOR_PATTERNS) if (re.test(content)) return vendor;
  return undefined;
}

export interface ClassifiedRecord extends DnsRecord {
  ownership: 'ours' | 'external' | 'unknown';
  vendor?: string;
}

export interface ZoneFingerprint {
  /** A hosting platform the website pointed at, if one was detected. */
  website?: string;
  /** A mail vendor the domain pointed at, if one was detected. */
  email?: string;
  /** Every record, classified. `external` = stands there but is not ours. */
  records: ClassifiedRecord[];
}

/**
 * Read the zone and say what is Fidscript's and what a previous platform
 * left behind. `tracked` is the set of (type:name) the ledger already owns —
 * those are 'ours' even if a value looks foreign (we may have replaced one).
 */
export function fingerprintZone(
  zone: DnsRecord[],
  opts: { platformDomain: string; serverIp?: string; tracked?: Set<string> },
): ZoneFingerprint {
  const { platformDomain, serverIp, tracked } = opts;
  let website: string | undefined;
  let email: string | undefined;
  // The TXT/SPF/DKIM fingerprint is more specific than the bare MX host: a
  // Resend domain's MX looks like SES, but its SPF include says Resend. So
  // the mail vendor is decided TXT-first, MX-second.
  let emailFromTxt: string | undefined;
  let emailFromMx: string | undefined;

  const records: ClassifiedRecord[] = zone.map((record) => {
    const key = `${record.type}:${record.name}`;
    const content = record.content ?? '';
    const contentLower = content.toLowerCase();

    // A record the ledger owns is ours, full stop.
    if (tracked?.has(key)) return { ...record, ownership: 'ours' };

    // Pointing at the platform's own host / IP is ours.
    if (serverIp && record.type === 'A' && content === serverIp) {
      return { ...record, ownership: 'ours' };
    }
    if (OWN_PLATFORM_HINTS.some((hint) => contentLower.includes(hint))) {
      return { ...record, ownership: 'ours' };
    }

    let ownership: ClassifiedRecord['ownership'] = 'unknown';
    let vendor: string | undefined;

    if (record.type === 'CNAME') {
      vendor = vendorForCname(content);
      ownership = vendor ? 'external' : 'unknown';
      if (vendor) website = vendor;
    } else if (record.type === 'MX') {
      vendor = vendorForMail(content);
      ownership = vendor ? 'external' : 'unknown';
      if (vendor && !emailFromMx) emailFromMx = vendor;
    } else if (record.type === 'TXT') {
      const spfVendor = vendorForMail(content);
      if (spfVendor) {
        ownership = 'external';
        vendor = spfVendor;
        if (!emailFromTxt) emailFromTxt = spfVendor;
      }
    }

    return { ...record, ownership, ...(vendor ? { vendor } : {}) };
  });

  email = emailFromTxt ?? emailFromMx;
  return { records, ...(website ? { website } : {}), ...(email ? { email } : {}) };
}

/**
 * The incumbent-mail shortcut the add-domain flow already used, extended:
 * it now distinguishes Resend and SendGrid (both ride on SES-looking MX) and
 * is happy to be fed a DoH MX answer instead of doing its own lookup.
 */
export function classifyMxAnswer(mxHosts: string[]): string {
  const joined = mxHosts.join(',');
  if (vendorForMail(joined)) return vendorForMail(joined)!;
  if (mxHosts.length > 0) return 'CUSTOM';
  return '';
}
