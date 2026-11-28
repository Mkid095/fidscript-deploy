/**
 * The shapes the platform serves.
 *
 * Only the ones this console uses. A shape is written down here when a
 * screen needs it, and it is checked against the API's answer when the API
 * changes.
 */

/** What a project is for. It is what the project's menu is derived from. */
export type ProjectShape = 'BACKEND' | 'DEPLOYMENT' | 'BOTH';

export interface User {
  id: string;
  email: string;
  name: string | null;
  role: string;
  mfaEnabled: boolean;
  mustChangePassword: boolean;
  preferredAuthMethod: 'PASSWORD' | 'MAGIC_CODE';
  /** When the first-time journey was finished. Null until it is. */
  onboardedAt: string | null;
  createdAt: string;
}

export interface Project {
  id: string;
  name: string;
  slug: string;
  description?: string | null;
  type: string;
  status: string;
  role?: string;
  ownerId?: string;
  subdomain?: string | null;
  /** What the project is for. */
  shape?: ProjectShape;
  /** Whether the deployment service is on for it. */
  deploymentOn?: boolean;
  /** Whether a push to the branch makes a new deployment. */
  autoDeploy?: boolean;
  /** The workspace this project belongs to, when it belongs to one. */
  organizationId?: string | null;
  organization?: { id: string; name: string; slug: string } | null;
  lastActivityAt?: string | null;
  /** When a deployment of this project last succeeded. */
  lastDeployAt?: string | null;
  /** The deployment currently answering for this project. */
  activeDeploymentId?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectSummary {
  id: string;
  name: string;
  slug: string;
  type: string;
  status: string;
  updatedAt: string;
}

export interface DeploymentSummary {
  id: string;
  projectId: string;
  projectName: string;
  projectSlug: string;
  status: string;
  deploymentUrl: string | null;
  createdAt: string;
  completedAt: string | null;
}

/**
 * The environment layer's report, as the platform stores and sends it.
 *
 * Names and verdicts only — a requirement says which variable and where it
 * was found; the report says what is missing or conflicting. A value the
 * operator set never reaches this shape, on the wire or in the row, so a
 * panel built on it can never leak a secret it is not meant to show.
 */
export interface EnvValidationResult {
  ok: boolean;
  framework?: string;
  /** The build target the check ran for, or 'root'. */
  service: string;
  gate: 'fail' | 'warn' | 'off';
  requirements: Array<{
    key: string;
    source: string;
    classification: 'required' | 'optional' | 'conditional';
    required: boolean;
    stage: 'build' | 'runtime' | 'both';
    visibility: 'public' | 'private' | 'internal';
    framework?: string;
    note?: string;
  }>;
  errors: Array<{ code: string; key?: string; message: string }>;
  warnings: Array<{ code: string; key?: string; message: string }>;
  checkedAt: string;
  environment: 'production' | 'preview' | 'development';
  /** The release's source SHA, when the check ran against a commit. */
  commitSha?: string;
  /** The BuildConfig revision the check ran against. */
  configRevision?: string;
  /** The names of the variables present in the checked environment. */
  setKeys: string[];
}

export interface AlertSummary {
  id: string;
  projectId: string;
  projectName: string;
  severity: string;
  status: string;
  message: string;
  createdAt: string;
}

export interface ActivityEntry {
  id: string;
  eventType: string;
  resourceType: string;
  projectName: string | null;
  timestamp: string;
}

export interface PlatformOverview {
  projects: {
    total: number;
    byStatus: Record<string, number>;
    recent: ProjectSummary[];
  };
  deployments: {
    total: number;
    running: number;
    failed: number;
    recent: DeploymentSummary[];
    failures: DeploymentSummary[];
  };
  alerts: {
    firing: number;
    recent: AlertSummary[];
  };
  activity: ActivityEntry[];
}

/** One of the applications the platform can have. */
export interface Application {
  id: string;
  title: string;
  summary: string;
  kind: 'core' | 'add-on';
  installed: boolean;
  installable: boolean;
  /** Where its console is, when it has one. */
  url: string | null;
  requires: string[];
  icon: string;
  apiHost: string | null;
}

export interface Session {
  id: string;
  expiresAt: string;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: string;
}

export interface ApiKey {
  id: string;
  name: string;
  permissions: string[];
  lastUsedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
  /** Whether this key may be used with the MCP server. */
  mcpEnabled: boolean;
  /** Which MCP tools the key may reach. Empty = all. */
  mcpScopes: string[];
}

/** A project's Instant app — its data plane. */
export interface InstantApp {
  appId: string;
  title: string;
  status: string;
  createdAt: string;
}
