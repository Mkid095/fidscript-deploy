/**
 * The scope catalogue — the single source, in the console, for what a scope
 * means. Every permission picker (device-link, device-code, api-keys) reads
 * its group headings and one-line descriptions from here, so the pickers
 * can never disagree about a scope.
 *
 * This mirrors the platform's own catalogue, served at
 * GET /auth/scope-catalogue (apps/api …/auth/constants/scope-allowlist.ts,
 * SCOPE_CATALOG). Keep the two in step when a scope is added: the API list
 * is the enforcement source (what a key may be granted); this table is the
 * UI source (how a grant is explained to the person making it).
 */

export interface ScopeCatalogEntry {
  /** The scope itself, e.g. "domains:write". */
  scope: string;
  /** The group heading shown above the block of scopes in a picker. */
  group: string;
  /** One line, shown under the scope name in a picker. */
  description: string;
}

export const SCOPE_CATALOG: ScopeCatalogEntry[] = [
  // Projects
  { scope: 'projects:read', group: 'Projects', description: 'See projects, their settings, and their deployments.' },
  { scope: 'projects:write', group: 'Projects', description: 'Create projects and change their settings.' },
  { scope: 'projects:delete', group: 'Projects', description: 'Delete projects (and their data).' },
  // Edge functions
  { scope: 'functions:read', group: 'Edge functions', description: "List and inspect the project's edge functions." },
  { scope: 'functions:write', group: 'Edge functions', description: 'Deploy, update, and delete edge functions.' },
  // Databases
  { scope: 'databases:read', group: 'Databases', description: "Read the project's databases and their records." },
  { scope: 'databases:write', group: 'Databases', description: "Write to the project's databases and tables." },
  // Storage
  { scope: 'storage:read', group: 'Storage', description: 'List and download files from project storage.' },
  { scope: 'storage:write', group: 'Storage', description: 'Upload, overwrite, and delete storage files.' },
  // Queues
  { scope: 'queues:read', group: 'Queues', description: 'Inspect queues and their jobs.' },
  { scope: 'queues:write', group: 'Queues', description: 'Create queues and enqueue or manage jobs.' },
  // Email
  { scope: 'email:send', group: 'Email', description: 'Send transactional email through the platform.' },
  { scope: 'email:read', group: 'Email', description: 'Read mailboxes, sent mail, and delivery status.' },
  { scope: 'email:write', group: 'Email', description: 'Manage mailboxes, aliases, domains, and email settings.' },
  // Scheduled jobs
  { scope: 'cron:read', group: 'Scheduled jobs', description: 'List scheduled jobs and their run history.' },
  { scope: 'cron:write', group: 'Scheduled jobs', description: 'Create and manage scheduled (cron) jobs.' },
  // Deployments
  { scope: 'deployments:read', group: 'Deployments', description: 'Read deployment history and build status.' },
  { scope: 'deployments:write', group: 'Deployments', description: 'Trigger and manage deployments.' },
  { scope: 'deployments:delete', group: 'Deployments', description: 'Roll back or remove deployments.' },
  // Domains
  { scope: 'domains:read', group: 'Domains & DNS', description: 'Read custom domains, DNS records, and health.' },
  { scope: 'domains:write', group: 'Domains & DNS', description: 'Verify domains and apply DNS record changes.' },
  { scope: 'domains:delete', group: 'Domains & DNS', description: 'Detach custom domains from a project.' },
  // Environment
  { scope: 'envvars:read', group: 'Environment', description: "List a project's environment variables (values masked)." },
  { scope: 'envvars:write', group: 'Environment', description: 'Set, update, and remove environment variables.' },
  // Observability
  { scope: 'monitoring:read', group: 'Observability', description: 'Read metrics, health, and alert state.' },
  { scope: 'monitoring:write', group: 'Observability', description: 'Configure monitoring and alert rules.' },
  { scope: 'logs:read', group: 'Observability', description: 'Read application and request logs.' },
  { scope: 'logs:write', group: 'Observability', description: 'Manage log retention and log pipelines.' },
  // Realtime
  { scope: 'realtime:read', group: 'Realtime', description: "Subscribe to the project's realtime channels." },
  { scope: 'realtime:write', group: 'Realtime', description: 'Publish to realtime channels and manage them.' },
  // AI
  { scope: 'ai:read', group: 'AI', description: 'Read AI configuration and usage.' },
  { scope: 'ai:write', group: 'AI', description: 'Configure AI providers, models, and keys.' },
  // Marketplace
  { scope: 'marketplace:read', group: 'Marketplace', description: 'Browse the application and package marketplace.' },
  { scope: 'marketplace:write', group: 'Marketplace', description: 'Install and manage marketplace applications.' },
  { scope: 'marketplace:submit', group: 'Marketplace', description: 'Submit your own packages to the marketplace.' },
  { scope: 'marketplace:admin', group: 'Marketplace', description: 'Moderate and manage the marketplace.' },
  // Package registry
  { scope: 'registry:read', group: 'Package registry', description: 'Install packages from the platform registry.' },
  { scope: 'registry:write', group: 'Package registry', description: 'Publish packages to the platform registry.' },
  // Account & sessions
  { scope: 'auth:read', group: 'Account & sessions', description: 'Read your account, sessions, and API keys.' },
  { scope: 'auth:write', group: 'Account & sessions', description: 'Update your account, sessions, and keys.' },
  // Organization
  { scope: 'org:read', group: 'Organization', description: 'Read the organization, its members, and teams.' },
  { scope: 'org:write', group: 'Organization', description: 'Update organization settings.' },
  { scope: 'org:manage-members', group: 'Organization', description: 'Invite and remove organization members.' },
  { scope: 'org:manage-teams', group: 'Organization', description: 'Create and manage teams and their roles.' },
];

/** What a picker shows for a scope it cannot find in the catalogue: the
 *    resource it names and nothing invented. */
const metaFor = (scope: string): ScopeCatalogEntry => {
  const hit = SCOPE_CATALOG.find((e) => e.scope === scope);
  if (hit) return hit;
  const [resource, ...rest] = scope.split(':');
  return {
    scope,
    group: resource ? resource[0].toUpperCase() + resource.slice(1) : 'Other',
    description: rest.length ? `Grant ${rest.join(' ')} on ${resource}.` : `Grant ${resource}.`,
  };
};

export interface ScopeGroup {
  /** The heading, e.g. "Domains & DNS". */
  group: string;
  /** The scopes under it, each with its description. */
  entries: ScopeCatalogEntry[];
}

/** Group a flat scope list the way a person thinks about it — resource
 *    first — with each entry carrying its catalogue description. A scope
 *    absent from the catalogue falls back to its own resource name. */
export function scopeGroups(scopes: string[]): ScopeGroup[] {
  const order: string[] = [];
  const byGroup = new Map<string, ScopeCatalogEntry[]>();
  for (const scope of scopes) {
    const entry = metaFor(scope);
    if (!byGroup.has(entry.group)) {
      order.push(entry.group);
      byGroup.set(entry.group, []);
    }
    byGroup.get(entry.group)!.push(entry);
  }
  return order.map((group) => ({ group, entries: byGroup.get(group)! }));
}
