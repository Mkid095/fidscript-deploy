import 'server-only';

import { serverApi as api } from './server';

/**
 * The project's email.
 *
 * Stalwart is behind all of this. The console never names it — the project
 * has domains, mailboxes and messages, and that is the whole of it.
 */

export interface EmailDomain {
  id: string;
  domain: string;
  /** pending, verified, active, failed… */
  status: string;
  ownershipToken: string | null;
  mxVerified: boolean;
  spfVerified: boolean;
  dkimVerified: boolean;
  dmarcVerified: boolean;
  dkimSelector: string | null;
  createdAt: string;
  /** The enforcement level the zone publishes (none | quarantine | reject). */
  dmarcPolicy?: string | null;
  /** Where the BIMI logo is served, when one is set. */
  bimiLogoUrl?: string | null;
  bimiLogoKey?: string | null;
}

export interface EmailStatus {
  projectId: string;
  domain: string | null;
  dkim: {
    selector: string | null;
    publicKey: string | null;
    /** The live record names the mail server wants published (rotates). */
    selectors: string[];
    verified: boolean;
  };
  spf: { verified: boolean };
  /**
   * The DMARC record, and the enforcement level the zone publishes — the
   * brand card's policy picker is keyed on `policy`, the check on `verified`.
   */
  dmarc: { verified: boolean; policy: string };
  /**
   * The BIMI state: whether a logo is set, where it is served, and whether
   * the `_bimi` record the zone carries points at it.
   */
  bimi: { configured: boolean; logoUrl: string | null; inZone: boolean };
  mx: {
    verified: boolean;
    /** The platform mail host, e.g. mail.<domain>. */
    host: string | null;
    /**
     * The apex MX target actually in the zone — a third-party host here
     * means mail lands somewhere else entirely, even when verified=false.
     */
    actualHost: string | null;
  };
  /** True when a check could not run (no zone / mail server down). */
  checksUnverifiable: boolean;
  cloudflare: { connected: boolean; zoneId: string | null };
  /**
   * The auto-integration: what this project's mail is riding on right now.
   * An ACTIVE mail domain sends the codes from the project's own name;
   * anything less means the platform company sender is the fallback in
   * force (never a failure — the default, stated plainly).
   */
  autoIntegration: {
    domain: string | null;
    /** PENDING | VERIFIED | ACTIVE | FAILED | NOT_CONFIGURED */
    domainStatus: string;
    fallbackInEffect: boolean;
    /** The company sender, e.g. noreply@fidscript.com. */
    fallbackSender: string;
  };
  status: string;
  smtpHost: string | null;
  imapHost: string | null;
  jmapUrl: string | null;
}

/** The project's platform-minted default sending key, decrypted on demand. */
export interface EmailDefaultKey {
  key: string;
  scopes: string[];
}

/** Where an alias routes its mail: into a project mailbox, out to an
 *  external address, or to a webhook. */
export interface AliasTarget {
  type: 'mailbox' | 'external' | 'webhook';
  mailboxId?: string;
  address?: string;
  url?: string;
}

export interface EmailAlias {
  id: string;
  domainId: string;
  localPart: string;
  description: string | null;
  isActive: boolean;
  /** Where the mail is routed. The platform's own record of the routing. */
  targets: AliasTarget[];
  createdAt: string;
  /** The domain name, attached by the page when it lists the project's mail. */
  domain?: string;
}

export interface EmailMessage {
  id: string;
  from: string;
  to: string;
  subject: string;
  status: string;
  createdAt: string;
}

export interface EmailAnalytics {
  total: number;
  rangeDays: number;
  byStatus: {
    queued: number;
    processing: number;
    sent: number;
    delivered: number;
    opened: number;
    clicked: number;
    bounced: number;
    [key: string]: number;
  };
}

export interface EmailMailbox {
  id: string;
  domainId: string;
  localPart: string;
  name: string | null;
  quota: number | string;
  isActive: boolean;
  createdAt: string;
  /** The account holder's personal / recovery email — where onboarding goes. */
  personalEmail?: string | null;
  /** Set when the mailbox proved it signs in with its password. */
  authVerifiedAt?: string | null;
  /** Set when the account setup instructions were last delivered. */
  onboardingSentAt?: string | null;
  /** The domain name, attached by the page when it lists the project's mail. */
  domain?: string;
}

/** How the mail of this project stands. */
export async function getEmailStatus(
  projectId: string,
): Promise<EmailStatus | null> {
  return api
    .get<EmailStatus>(`/projects/${projectId}/email/status`)
    .catch(() => null);
}

/**
 * The project's default sending key, the one the auto-integration minted
 * when it linked the domain — read back in the clear so an app (or the
 * install/setup system) can hand it over instead of re-minting. `null`
 * until the project has linked a domain and the key exists.
 */
export async function getEmailDefaultKey(
  projectId: string,
): Promise<EmailDefaultKey | null> {
  return api
    .get<EmailDefaultKey | null>(`/projects/${projectId}/email/api-keys/default`)
    .catch(() => null);
}

/** The domains the project sends and receives mail for. */
export async function getEmailDomains(
  projectId: string,
): Promise<EmailDomain[]> {
  return api
    .get<EmailDomain[]>(`/projects/${projectId}/email/domains`)
    .catch(() => []);
}

/** The state of a self-hosted mail activation run, as the wizard shows it. */
export interface EmailActivationStatus {
  id: string;
  domain: string | null;
  state: string;
  targetUserEmail: string | null;
  deliveryStatus: string | null;
  detectedWebsite: string | null;
  detectedEmail: string | null;
  confirmations: Array<{
    type: string;
    name: string;
    existing: string[];
    reason?: string;
  }>;
  testMailbox: string | null;
  lastError: string | null;
  nextCheckAt: string | null;
  updatedAt: string;
  active: boolean;
}

/**
 * The activation run for a mail domain, or null when there is none. The
 * wizard is driven by this: every step the console shows is a read of it.
 */
export async function getEmailActivationStatus(
  projectId: string,
  domainId: string,
): Promise<EmailActivationStatus | null> {
  return api
    .get<EmailActivationStatus | null>(
      `/projects/${projectId}/email/domains/${domainId}/activation`,
    )
    .catch(() => null);
}

/** The mailboxes of the project. */
export async function getEmailMailboxes(
  projectId: string,
): Promise<EmailMailbox[]> {
  return api
    .get<EmailMailbox[]>(`/projects/${projectId}/email/mailboxes`)
    .catch(() => []);
}

/** The keys that send mail on this project's behalf. */
export async function getEmailApiKeys(
  projectId: string,
): Promise<Array<{ id: string; name: string; createdAt: string }>> {
  return api
    .get<
      Array<{ id: string; name: string; createdAt: string }>
    >(`/projects/${projectId}/email/api-keys`)
    .catch(() => []);
}

export interface EmailWebhook {
  id: string;
  url: string;
  events: string[];
  isActive?: boolean;
}

/** The catch-all rule of a domain: where unmatched mail lands. */
export interface EmailCatchAll {
  id: string;
  domainId: string;
  target: {
    type: 'mailbox' | 'external' | 'webhook';
    mailboxId?: string;
    address?: string;
    url?: string;
  };
  isActive: boolean;
}

/** The webhooks — the places the mail's story is told. */
export async function getEmailWebhooks(
  projectId: string,
): Promise<EmailWebhook[]> {
  const response = await api
    .get<{
      webhooks?: EmailWebhook[];
      subscriptions?: EmailWebhook[];
    }>(`/projects/${projectId}/email/webhooks`)
    .catch(() => ({
      webhooks: [] as EmailWebhook[],
      subscriptions: [] as EmailWebhook[],
    }));
  return response.webhooks ?? response.subscriptions ?? [];
}

/** The catch-all rule for a domain — where unmatched mail lands. */
export async function getEmailCatchAll(
  projectId: string,
  domainId: string,
): Promise<EmailCatchAll | null> {
  return api
    .get<EmailCatchAll>(`/projects/${projectId}/email/domains/${domainId}/catch-all`)
    .catch(() => null);
}

/** The aliases — an address that forwards somewhere else. */
export async function getEmailAliases(
  projectId: string,
): Promise<EmailAlias[]> {
  return api
    .get<EmailAlias[]>(`/projects/${projectId}/email/aliases`)
    .catch(() => []);
}

/** The messages this project has sent and received. */
export async function getEmailMessages(
  projectId: string,
): Promise<EmailMessage[]> {
  // The API's default window is the 50 newest overall; a busy project's older
  // outbound rows would be pushed out and its "Sent" view would undercount.
  // Fetch a wider window so what went out stays visible, not just the tail.
  return api
    .get<EmailMessage[]>(`/projects/${projectId}/email/messages?limit=200`)
    .catch(() => []);
}

/** How the mail has been going — delivered, bounced, opened. */
export async function getEmailAnalytics(
  projectId: string,
): Promise<EmailAnalytics | null> {
  return api
    .get<EmailAnalytics>(`/projects/${projectId}/email/analytics/overview`)
    .catch(() => null);
}

/** Per-domain reputation: score, tier, the kill switches, warmup, abuse trail. */
export interface EmailReputationReport {
  domains: Array<{
    id: string;
    domain: string;
    status: string;
    reputation: {
      reputationScore: number;
      tier: string;
      bounceRate: number;
      complaintRate: number;
      deliveryRate: number;
      engagementRate: number;
      sendingPaused: boolean;
      emergencyStop: boolean;
      updatedAt: string;
    } | null;
    warmup: {
      currentDailyLimit: number;
      targetDailyLimit: number;
      stage: number;
      isActive: boolean;
    } | null;
  }>;
  abuseEvents: Array<{
    id: string;
    domainId: string | null;
    type: string;
    severity: string;
    details: unknown;
    createdAt: string;
  }>;
}

export interface EmailIpReputationSample {
  id: string;
  ipAddress: string;
  blocklist: string;
  listed: boolean;
  response: string | null;
  checkedAt: string;
}

export async function getEmailReputation(
  projectId: string,
): Promise<EmailReputationReport | null> {
  return api
    .get<EmailReputationReport>(`/projects/${projectId}/email/reputation`)
    .catch(() => null);
}

/** The shared outbound IP's blocklist samples — platform-wide. */
export async function getEmailIpReputation(
  projectId: string,
): Promise<EmailIpReputationSample[]> {
  return api
    .get<EmailIpReputationSample[]>(
      `/projects/${projectId}/email/ip-reputation?limit=12`,
    )
    .catch(() => []);
}
