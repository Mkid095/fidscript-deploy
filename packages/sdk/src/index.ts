/**
 * Phase 16 — FIDScript Platform SDK
 *
 * One canonical SDK for the entire FIDScript Deploy platform.
 * Consolidates and supersedes the old `apps/sdk` (axios) and `packages/sdk` (fetch).
 *
 * Usage:
 * ```ts
 * import { createFidscript } from '@fidscript-deploy/sdk';
 *
 * const fs = createFidscript({
 *   baseURL: 'https://api.your-deployment.example.com',
 *   apiKey: process.env.FIDSCRIPT_API_KEY,
 * });
 * const projects = await fs.projects.list();
 * ```
 *
 * `baseURL` is REQUIRED. There is no hardcoded default — every consumer of
 * this open-source SDK must explicitly point to their own API host. This is
 * deliberate: no implicit credential leakage, no silent cross-instance calls.
 */

import { FidscriptClient, FidscriptClientOptions } from './client';
import { AuthModule } from './modules/auth';
import { ProjectsModule } from './modules/projects';
import { DeploymentsModule } from './modules/deployments';
import { ObservabilityModule } from './modules/observability';
import { StorageModule } from './modules/storage';
import { DatabasesModule, DatabaseProvider } from './modules/databases';
export { DatabaseProvider };
export type { Database, TableInfo, ColumnInfo, RealtimeEvent, MigrationRecord, DataResult, Op } from './modules/databases-types';
export type { Project, ProjectMember as ProjectMembership, Organization } from './modules/projects-types';
import { DomainsModule } from './modules/domains';
import { EmailModule, AdminMailboxModule, AdminAttachmentConfigModule, AdminMailConnectionModule, MailConnectionInfo } from './modules/email';
import type {
  PlatformMailboxMessage,
  PlatformMailboxSummary,
  PlatformMailboxesResponse,
  CreatePlatformMailboxResponse,
  ListPlatformMessagesResponse,
  AdminSendMailResponse,
  AdminAttachmentConfig,
  StorageBackend,
  MailboxMessage,
  EmailDomain,
  EmailDomainCreated,
  Mailbox,
  EmailAlias,
} from '@fidscript-deploy/types';
import { FunctionsModule } from './modules/functions';
import { QueuesModule } from './modules/queues';
import { CronModule } from './modules/cron';
import { RealtimeModule } from './modules/realtime';
import { MonitoringModule } from './modules/monitoring';
import { LoggingModule } from './modules/logging';
import { TemplatesModule } from './modules/templates';
import { GithubModule } from './modules/github';
import { InstallationModule } from './modules/installation';
import { InstantModule } from './modules/instant';
import { ApplicationsModule } from './modules/applications';
import { RegistryModule } from './modules/registry';
import { OverviewModule } from './modules/overview';
import { WhatsappModule } from './modules/whatsapp';
import { NotificationsModule } from './modules/notifications';
import {
  FidscriptError,
  AuthError,
  NotFoundError,
  ValidationError,
  RateLimitError,
} from './modules/errors';

export { FidscriptClient, FidscriptClientOptions };
export { FidscriptError, AuthError, NotFoundError, ValidationError, RateLimitError };
export type { PlatformOverview, OverviewProject, OverviewDeployment, OverviewAlert, OverviewActivity } from './modules/overview';
export { AuthModule, ProjectsModule, DeploymentsModule, ObservabilityModule, StorageModule, DatabasesModule, DomainsModule, EmailModule, FunctionsModule, QueuesModule, CronModule, RealtimeModule, MonitoringModule, LoggingModule, TemplatesModule, GithubModule, InstallationModule, NotificationsModule, InstantModule, ApplicationsModule, OverviewModule, WhatsappModule, RegistryModule };
export type { RequestEvent, RequestRouteStat, RequestsOverview, RequestEventsResult, AppLogLine, AppLogsResult } from './modules/observability';
export type { Application, InstallJob } from './modules/applications';
export type { ProjectRegistryOverview, RegistryConnectionView, CataloguePackage, CatalogueResult, RegistryConfiguration } from './modules/registry';
export type { InstantAppStatus, InstantClientConfig } from './modules/instant';
export type { WhatsappInstance, WhatsappState } from './modules/whatsapp';
export { AdminMailboxModule, AdminAttachmentConfigModule, AdminMailConnectionModule, type PlatformMailboxMessage, type PlatformMailboxSummary, type PlatformMailboxesResponse, type CreatePlatformMailboxResponse, type ListPlatformMessagesResponse, type AdminSendMailResponse, type AdminAttachmentConfig, type StorageBackend, type MailboxMessage, type EmailDomain, type EmailDomainCreated, type Mailbox, type EmailAlias, type MailConnectionInfo };
export type { Domain, DnsConnection, DomainHealth, DomainHealthStatus, DnsRecord, DnsRecordCategory, DnsRecordStatus, DnsRecordsResponse, DomainSslInfo, DomainType, DomainCapabilities, DomainReconciliationStatus, DomainVerificationRun, DomainIncident } from './modules/domains-types';
export type { DomainHealthTimelineEntry, DomainWizardStatus, WizardStage, WizardRecord, WizardRecordStatus } from './modules/domains-types-wizard';
export type { UserNotification, ActivityEntry } from './modules/notifications';
export type { RealtimeEventHandler } from './modules/realtime';

export interface FidscriptSDK {
  auth: AuthModule;
  projects: ProjectsModule;
  deployments: DeploymentsModule;
  storage: StorageModule;
  databases: DatabasesModule;
  /** Convenience: returns a DatabaseProvider for the given database id. */
  database(databaseId: string): DatabaseProvider;
  domains: DomainsModule;
  email: EmailModule;
  functions: FunctionsModule;
  queues: QueuesModule;
  cron: CronModule;
  realtime: RealtimeModule;
  monitoring: MonitoringModule;
  logs: LoggingModule;
  templates: TemplatesModule;
  github: GithubModule;
  installation: InstallationModule;
  notifications: NotificationsModule;
  /** The Instant BaaS — the project's data plane. */
  instant: InstantModule;
  /** The applications an operator can have on a platform. */
  applications: ApplicationsModule;
  overview: OverviewModule;
  /** The WhatsApp platform, from the operator's side. */
  whatsapp: WhatsappModule;
  /** The registry, at project level: the project's slice of the platform's. */
  registry: RegistryModule;
  /**
   * The machine's own records, read per project: the edge's request log and
   * the app's container logs. This is where a debugger reads what the app
   * was asked, which of it failed, and what the app itself said.
   */
  observability: ObservabilityModule;
}

export function createFidscript(options: {
  apiKey?: string;
  baseURL: string;
  timeout?: number;
  maxRetries?: number;
  onUnauthorized?: () => Promise<string | null>;
}): FidscriptSDK {
  const client = new FidscriptClient(options);
  return {
    auth: new AuthModule(client),
    projects: new ProjectsModule(client),
    deployments: new DeploymentsModule(client),
    storage: new StorageModule(client),
    databases: new DatabasesModule(client),
    database: (id: string) => new DatabasesModule(client).database(id),
    domains: new DomainsModule(client),
    email: new EmailModule(client),
    functions: new FunctionsModule(client),
    queues: new QueuesModule(client),
    cron: new CronModule(client),
    realtime: new RealtimeModule(client),
    monitoring: new MonitoringModule(client),
    logs: new LoggingModule(client),
    templates: new TemplatesModule(client),
    github: new GithubModule(client),
    installation: new InstallationModule(client),
    notifications: new NotificationsModule(client),
    instant: new InstantModule(client),
    applications: new ApplicationsModule(client),
    overview: new OverviewModule(client),
    whatsapp: new WhatsappModule(client),
    registry: new RegistryModule(client),
    observability: new ObservabilityModule(client),
  };
}
