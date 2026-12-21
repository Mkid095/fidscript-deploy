export const SCOPE_ALLOWLIST = [
  // Project-scoped
  'projects:read',
  'projects:write',
  'projects:delete',
  // Compute
  'functions:read',
  'functions:write',
  // Data
  'databases:read',
  'databases:write',
  'storage:read',
  'storage:write',
  'queues:read',
  'queues:write',
  // Email
  'email:send',
  'email:read',
  'email:write',
  // Scheduler
  'cron:read',
  'cron:write',
  // Deploy
  'deployments:read',
  'deployments:write',
  'deployments:delete',
  // Domains
  'domains:read',
  'domains:write',
  'domains:delete',
  // Env vars
  'envvars:read',
  'envvars:write',
  // Observability
  'monitoring:read',
  'monitoring:write',
  'logs:read',
  'logs:write',
  // Realtime
  'realtime:read',
  'realtime:write',
  // AI
  'ai:read',
  'ai:write',
  // Marketplace
  'marketplace:read',
  'marketplace:write',
  'marketplace:submit',
  'marketplace:admin',
  // Registry (the package registry's own account, linked to the user)
  'registry:read',
  'registry:write',
  // Auth / sessions (account-level)
  'auth:read',
  'auth:write',
  // Organization
  'org:read',
  'org:write',
  'org:manage-members',
  'org:manage-teams',
] as const;

export type Scope = (typeof SCOPE_ALLOWLIST)[number];
export const SCOPE_SET = new Set<string>(SCOPE_ALLOWLIST);

/**
 * The scope catalogue — every scope the platform knows, with the group a
 * person thinks in and the one-line explanation a picker shows beside it.
 *
 * This is the single source of truth for "what does a scope mean":
 * - the dashboard's pickers read it (grouped, explained, professional);
 * - the CLI's `fidscript keys scopes` prints it, so an agent can read
 *   what each permission reaches before it asks a person to grant one.
 *
 * The `scope` values are the same strings as SCOPE_ALLOWLIST; a scope added
 * to the allowlist without a catalogue entry simply has no description yet.
 */
export interface ScopeCatalogEntry {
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
  // Registry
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

/** Look up a scope's catalogue entry, if one exists. */
export function scopeCatalogEntry(scope: string): ScopeCatalogEntry | undefined {
  return SCOPE_CATALOG.find((e) => e.scope === scope);
}
