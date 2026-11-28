/**
 * The design system's shared types, trimmed from FIDSCRIPTUI.
 *
 * The charts and status labels speak these shapes; every page maps the real
 * API data into them before rendering. Nothing here is a mock dataset — the
 * mock arrays from the design repo were deliberately not ported.
 */

export type SettingsTab =
  | 'account'
  | 'applications'
  | 'credentials'
  | 'api-keys'
  | 'integrations';

export type ProjectPage =
  | 'overview'
  | 'members'
  | 'activity'
  | 'backend'
  | 'connect'
  | 'deployments'
  | 'domains'
  | 'databases'
  | 'email'
  | 'packages'
  | 'monitoring'
  | 'logs'
  | 'settings';

export type DeployStatus =
  | 'success'
  | 'blocked'
  | 'failed'
  | 'building'
  | 'queued';

export type TimeWindow = '15m' | '1h' | '6h' | '24h';
export type VelocityRange = '7d' | '14d' | '30d';
export type ContainerMetric = 'memoryMb' | 'cpuPct' | 'diskKb' | 'networkMb';
export type HealthState = 'Healthy' | 'Unhealthy' | 'Unknown' | 'Not configured';

/** One day in the deployment-velocity chart. */
export interface VelocityPoint {
  date: string;
  success: number;
  blocked: number;
  failed: number;
}

/** One tick in the host telemetry chart. */
export interface TelemetryPoint {
  label: string;
  cpuCores: number;
  memoryGb: number;
  networkMbps: number;
}

/** One segment in the storage-composition bar. */
export interface StorageSegment {
  id: string;
  label: string;
  gb: number;
  note: string;
  colorClass: string;
  hex: string;
}

/** One bar in the build-history strip. */
export interface BuildBar {
  id: string;
  commit: string;
  status: 'success' | 'failed' | 'blocked' | 'building';
  duration: string;
}

/** One tick in the project's container charts (two replicas each). */
export interface ReplicaPoint {
  label: string;
  cpuA: number;
  cpuB: number;
  memA: number;
  memB: number;
}

/** One day in the project-activity histogram. */
export interface ActivityDay {
  day: string;
  deployments: number;
  domains: number;
  database: number;
}

/** Per-day outbound email volume. */
export interface EmailDay {
  label: string;
  sent: number;
}

export interface LevelCounts {
  debug: number;
  info: number;
  warn: number;
  error: number;
  fatal: number;
}
