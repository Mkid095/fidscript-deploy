/**
 * MCP Permission Service — tool-level permission registry for MCP server.
 *
 * Defines which permissions each MCP tool requires, and provides validation
 * logic checked before every MCP tool call.
 *
 * Permission model:
 * - Each MCP tool maps to one or more Permission values
 * - An MCP API key has a set of mcpScopes (subset of Permission values)
 * - Empty mcpScopes = full access (legacy/initial keys)
 * - mcpEnabled must be true to use MCP at all
 *
 * The scope names are the platform's own scope catalogue (SCOPE_ALLOWLIST)
 * — the same list the dashboard's token picker shows — so a key scoped
 * "just enough" for the CLI covers the MCP tools of the same family.
 * The catalogue below is derived from the MCP server's tool families, one
 * scope (or scope pair) per family; every tool the server advertises maps
 * into it.
 */
import { Injectable } from '@nestjs/common';

// ── Permission definitions (platform scope catalogue) ───────────────────────

export enum Permission {
  // Compute
  FUNCTIONS_READ = 'functions:read',
  FUNCTIONS_WRITE = 'functions:write',
  // Data
  DATABASES_READ = 'databases:read',
  DATABASES_WRITE = 'databases:write',
  STORAGE_READ = 'storage:read',
  STORAGE_WRITE = 'storage:write',
  QUEUES_READ = 'queues:read',
  QUEUES_WRITE = 'queues:write',
  // Email
  EMAIL_SEND = 'email:send',
  EMAIL_READ = 'email:read',
  // Scheduler
  CRON_READ = 'cron:read',
  CRON_WRITE = 'cron:write',
  // Deploy
  DEPLOYMENTS_READ = 'deployments:read',
  DEPLOYMENTS_WRITE = 'deployments:write',
  DEPLOYMENTS_DELETE = 'deployments:delete',
  // Domains
  DOMAINS_READ = 'domains:read',
  DOMAINS_WRITE = 'domains:write',
  // Projects
  PROJECTS_READ = 'projects:read',
  PROJECTS_WRITE = 'projects:write',
  // Environment
  ENVVARS_READ = 'envvars:read',
  ENVVARS_WRITE = 'envvars:write',
  // Observability
  MONITORING_READ = 'monitoring:read',
  MONITORING_WRITE = 'monitoring:write',
  LOGS_READ = 'logs:read',
  LOGS_WRITE = 'logs:write',
  // Realtime
  REALTIME_READ = 'realtime:read',
  REALTIME_WRITE = 'realtime:write',
  // AI
  AI_READ = 'ai:read',
  AI_WRITE = 'ai:write',
  // Marketplace
  MARKETPLACE_READ = 'marketplace:read',
  MARKETPLACE_WRITE = 'marketplace:write',
  MARKETPLACE_SUBMIT = 'marketplace:submit',
  // Registry
  REGISTRY_READ = 'registry:read',
  REGISTRY_WRITE = 'registry:write',
  // Auth / organizations
  AUTH_READ = 'auth:read',
  AUTH_WRITE = 'auth:write',
  ORG_READ = 'org:read',
  ORG_WRITE = 'org:write',
}

// ── Tool → Permissions mapping ───────────────────────────────────────────────
// One entry per tool the MCP server (apps/mcp-server/src/tools) advertises.
// A missing tool is denied by canAccess — the list must stay in lockstep.

export const TOOL_PERMISSIONS: Record<string, Permission[]> = {
  // Compute
  functions_list: [Permission.FUNCTIONS_READ],
  functions_get: [Permission.FUNCTIONS_READ],
  functions_create: [Permission.FUNCTIONS_WRITE],
  functions_update: [Permission.FUNCTIONS_WRITE],
  functions_delete: [Permission.FUNCTIONS_WRITE],
  functions_deploy: [Permission.FUNCTIONS_WRITE],
  functions_invoke: [Permission.FUNCTIONS_WRITE],
  // Data
  databases_list: [Permission.DATABASES_READ],
  databases_get: [Permission.DATABASES_READ],
  databases_create: [Permission.DATABASES_WRITE],
  databases_delete: [Permission.DATABASES_WRITE],
  databases_backup: [Permission.DATABASES_WRITE],
  databases_restore: [Permission.DATABASES_WRITE],
  storage_list: [Permission.STORAGE_READ],
  storage_get: [Permission.STORAGE_READ],
  storage_create: [Permission.STORAGE_WRITE],
  storage_upload: [Permission.STORAGE_WRITE],
  storage_delete: [Permission.STORAGE_WRITE],
  queues_list: [Permission.QUEUES_READ],
  queues_get: [Permission.QUEUES_READ],
  queues_create: [Permission.QUEUES_WRITE],
  queues_delete: [Permission.QUEUES_WRITE],
  queues_publish: [Permission.QUEUES_WRITE],
  // Email
  email_send: [Permission.EMAIL_SEND],
  email_send_template: [Permission.EMAIL_SEND],
  email_inbox: [Permission.EMAIL_READ],
  email_status: [Permission.EMAIL_READ],
  email_templates: [Permission.EMAIL_READ],
  email_domains: [Permission.EMAIL_READ],
  email_analytics: [Permission.EMAIL_READ],
  email_suppressions: [Permission.EMAIL_SEND],
  // Scheduler
  cron_list: [Permission.CRON_READ],
  cron_get: [Permission.CRON_READ],
  cron_create: [Permission.CRON_WRITE],
  cron_update: [Permission.CRON_WRITE],
  cron_delete: [Permission.CRON_WRITE],
  cron_trigger: [Permission.CRON_WRITE],
  // Deploy
  deployments_list: [Permission.DEPLOYMENTS_READ],
  deployments_get: [Permission.DEPLOYMENTS_READ],
  deployments_create: [Permission.DEPLOYMENTS_WRITE],
  deployments_stop: [Permission.DEPLOYMENTS_WRITE],
  deployments_restart: [Permission.DEPLOYMENTS_WRITE],
  deployments_rollback: [Permission.DEPLOYMENTS_WRITE],
  deployments_destroy: [Permission.DEPLOYMENTS_WRITE, Permission.DEPLOYMENTS_DELETE],
  // Domains
  domain_list: [Permission.DOMAINS_READ],
  domain_add: [Permission.DOMAINS_WRITE],
  domain_verify: [Permission.DOMAINS_WRITE],
  // Projects
  project_list: [Permission.PROJECTS_READ],
  project_create: [Permission.PROJECTS_WRITE],
  // Environment
  env_var_list: [Permission.ENVVARS_READ],
  env_var_set: [Permission.ENVVARS_WRITE],
  env_var_delete: [Permission.ENVVARS_WRITE],
  // Realtime
  realtime_list: [Permission.REALTIME_READ],
  realtime_get: [Permission.REALTIME_READ],
  realtime_create: [Permission.REALTIME_WRITE],
  realtime_delete: [Permission.REALTIME_WRITE],
  // Monitoring
  monitoring_list: [Permission.MONITORING_READ],
  monitoring_get: [Permission.MONITORING_READ],
  monitoring_create: [Permission.MONITORING_WRITE],
  monitoring_update: [Permission.MONITORING_WRITE],
  monitoring_delete: [Permission.MONITORING_WRITE],
  monitoring_acknowledge: [Permission.MONITORING_WRITE],
  monitoring_resolve: [Permission.MONITORING_WRITE],
  monitoring_record: [Permission.MONITORING_WRITE],
  monitoring_test: [Permission.MONITORING_WRITE],
  // Logging
  logging_query: [Permission.LOGS_READ],
  logging_get: [Permission.LOGS_READ],
  logging_tail: [Permission.LOGS_READ],
  logging_list: [Permission.LOGS_READ],
  logging_create: [Permission.LOGS_WRITE],
  logging_delete: [Permission.LOGS_WRITE],
  logging_ingest: [Permission.LOGS_WRITE],
  logging_update: [Permission.LOGS_WRITE],
  // AI
  ai_list: [Permission.AI_READ],
  ai_get: [Permission.AI_READ],
  ai_create: [Permission.AI_WRITE],
  ai_send: [Permission.AI_WRITE],
  ai_assist: [Permission.AI_WRITE],
  ai_diagnose: [Permission.AI_WRITE],
  ai_explain: [Permission.AI_WRITE],
  ai_generate: [Permission.AI_WRITE],
  ai_recommend: [Permission.AI_WRITE],
  ai_suggest: [Permission.AI_WRITE],
  // Marketplace
  marketplace_browse: [Permission.MARKETPLACE_READ],
  marketplace_search: [Permission.MARKETPLACE_READ],
  marketplace_list: [Permission.MARKETPLACE_READ],
  marketplace_get: [Permission.MARKETPLACE_READ],
  marketplace_submit: [Permission.MARKETPLACE_SUBMIT],
  // Instant (project infrastructure)
  instant_provision: [Permission.PROJECTS_WRITE],
  instant_status: [Permission.PROJECTS_READ],
  instant_config: [Permission.PROJECTS_WRITE],
  instant_delete: [Permission.PROJECTS_WRITE],
  // Auth / organizations
  auth_send_verification: [Permission.AUTH_WRITE],
  auth_verify_email: [Permission.AUTH_READ],
  auth_reset_password: [Permission.AUTH_WRITE],
  auth_list_sessions: [Permission.AUTH_READ],
  auth_revoke_session: [Permission.AUTH_WRITE],
  auth_revoke_all_sessions: [Permission.AUTH_WRITE],
  auth_list_organizations: [Permission.ORG_READ],
  auth_create_organization: [Permission.ORG_WRITE],
  auth_get_organization: [Permission.ORG_READ],
  auth_invite_user: [Permission.ORG_WRITE],
  auth_list_org_members: [Permission.ORG_READ],
  auth_list_org_teams: [Permission.ORG_READ],
  auth_create_team: [Permission.ORG_WRITE],
  auth_accept_invitation: [Permission.AUTH_WRITE],
  // Registry
  registry_status: [Permission.REGISTRY_READ],
  registry_packages: [Permission.REGISTRY_READ],
  registry_config: [Permission.REGISTRY_WRITE],
};

@Injectable()
export class McpPermissionService {
  /**
   * Check whether a given set of scopes grants access to a specific tool.
   * Empty scopes array = full access (bypass check) — the same rule the
   * key-creation UI applies ("leave all off for full access").
   */
  canAccess(scopes: string[], toolName: string): boolean {
    if (scopes.length === 0) return true; // Full access

    const required = TOOL_PERMISSIONS[toolName];
    if (!required) return false; // Unknown tool = deny

    // All required permissions must be present in scopes
    return required.every(p => scopes.includes(p));
  }

  /** Get all permissions required for a tool. Returns undefined if tool unknown. */
  getRequiredPermissions(toolName: string): Permission[] | undefined {
    return TOOL_PERMISSIONS[toolName];
  }

  /** Validate a scope string is a known Permission value. */
  isValidScope(scope: string): scope is Permission {
    return Object.values(Permission).includes(scope as Permission);
  }

  /** Get all valid permission values. */
  getAllPermissions(): string[] {
    return [...new Set(Object.values(Permission))];
  }
}
