import 'server-only';

import { serverApi as api } from './server';

/**
 * The registry, at project level.
 *
 * The registry is shared infrastructure — one registry for the platform.
 * What a project owns is the choice: which account is connected, which
 * packages are this project's, and what happens when one of them updates.
 */

export type RegistryConnectionState =
  | 'NOT_CONNECTED'
  | 'VERIFYING'
  | 'VERIFIED'
  | 'UNREACHABLE'
  | 'CATALOG_SYNCED'
  | 'DEGRADED'
  | 'DISCONNECTED';

export type RegistryUpdatePolicy = 'MANUAL' | 'NOTIFY' | 'AUTO_COMPAT';

export type PackageSyncState =
  | 'UP_TO_DATE'
  | 'UPDATE_AVAILABLE'
  | 'APPROVAL_REQUIRED'
  | 'INSTALLING'
  | 'SYNCHRONIZED'
  | 'FAILED';

export interface ProjectRegistryAccountView {
  id: string;
  /** The registry username. */
  name: string;
  /** Where update notices go. Empty when the owner connected by username alone. */
  email: string | null;
  /** The platform made it, or the owner connected it. */
  source: 'GENERATED' | 'CONNECTED';
  verifiedAt: string | null;
}

export interface ProjectRegistryConnectionView {
  id: string;
  account: ProjectRegistryAccountView;
  state: RegistryConnectionState;
  registryUrl: string;
  updatePolicy: RegistryUpdatePolicy;
  /** Where update notices are emailed; the account's own address when unset. */
  notifyEmail: string | null;
  lastVerifiedAt: string | null;
  lastCatalogueSyncAt: string | null;
}

export interface ProjectPackageAssignmentView {
  id: string;
  packageName: string;
  packageScope: string | null;
  desiredVersionRange: string | null;
  installedVersion: string | null;
  latestVersion: string | null;
  syncState: PackageSyncState;
  lastError: string | null;
  lastSyncedAt: string | null;
}

export interface ProjectRegistryOverview {
  registryUrl: string;
  tokenUrl: string;
  connections: ProjectRegistryConnectionView[];
  assignments: {
    total: number;
    bySyncState: Record<string, number>;
    updatesAvailable: number;
    packages: ProjectPackageAssignmentView[];
  };
  notices: {
    pending: number;
    byKind: Record<string, number>;
  };
  /** Whether this registry's revocation is something the platform can drive. */
  revocation: 'supported' | 'user-side-only';
}

export interface CataloguePackage {
  name: string;
  scope: string;
  latestVersion: string;
  description?: string;
  assigned: boolean;
  installedVersion: string | null;
  desiredVersionRange: string | null;
  syncState: PackageSyncState | null;
}

export interface ProjectRegistryCatalogue {
  reachable: boolean;
  registryUrl: string;
  packages: CataloguePackage[];
  note?: string;
}

export interface PackageNoticeView {
  id: string;
  packageName: string;
  kind: 'NEW_PACKAGE' | 'NEW_VERSION';
  version: string | null;
  state: 'PENDING' | 'DISMISSED' | 'APPLIED' | 'IGNORED';
  detail: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectRegistryNotices {
  pending: PackageNoticeView[];
  answered: PackageNoticeView[];
}

/** The project's package notices, pending and answered. */
export function getProjectRegistryNotices(projectId: string) {
  return api.get<ProjectRegistryNotices>(
    `/projects/${projectId}/registry/notices`,
  );
}

/** The project's registry: connections, assignments, notices, settings. */
export function getProjectRegistryOverview(projectId: string) {
  return api.get<ProjectRegistryOverview>(
    `/projects/${projectId}/registry`,
  );
}

/** What the registry holds, with the project's choices marked on it. */
export function getProjectRegistryCatalogue(
  projectId: string,
  scope?: string,
  query?: string,
) {
  return api.get<ProjectRegistryCatalogue>(
    `/projects/${projectId}/registry/catalogue`,
    { scope, q: query },
  );
}
