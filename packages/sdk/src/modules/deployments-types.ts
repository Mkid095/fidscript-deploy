/**
 * Deployments module — public type contracts.
 * Extracted from deployments.ts to keep the module under the ANPAS 150-line limit.
 */

export interface Deployment {
  id: string;
  projectId: string;
  releaseId: string | null;
  status: string;
  deploymentUrl: string | null;
  rolledBackToId: string | null;
  // Why the row is where it is, in the platform's own words: the queue
  // writes it on every transition (waiting, superseded, failed,
  // cancelled), so a status without a reason is never a guess.
  failureReason?: string | null;
  // Where the deployment came from: git-push | manual | retry | rollback.
  triggerSource?: string | null;
  // The deployment this one was superseded by / retried from, when either.
  supersededBy?: string | null;
  retriedFrom?: string | null;
  // The last stage reached, and the append-only timeline it built:
  // [{ stage, at }] — waiting, building, deploying, complete, failed,
  // superseded, cancelled.
  stage?: string | null;
  stageLog?: Array<{ stage: string; at: string }> | null;
  // When the build itself started (first real work), read off the
  // timeline; null while the row is still only waiting.
  startedAt?: string | null;
  // The build's own duration, separate from the queue wait.
  buildDurationMs?: number | null;
  // Where a QUEUED row stands in the lane, 1 being the head.
  queuePosition?: number | null;
  // The live cutover, on a DEPLOYING row: what the flip has done so far,
  // and the verdict — progressing inside the startup budget, stuck past it.
  cutover?: {
    newContainer: { name: string; running: boolean; healthy: boolean };
    oldStillServing: boolean;
    waitingMs: number;
    verdict: 'progressing' | 'stuck';
  } | null;
  createdAt: string;
  completedAt: string | null;
  // Enriched fields from the API response
  branch?: string;
  commitSha?: string;
  commitMessage?: string;
  imageTag?: string;
  sourceUrl?: string;
  sourceType?: 'git' | 'archive';
  createdBy?: string;
  envValidation?: unknown;
  // Where the built image went: pushed (durable in the registry), skipped
  // (no registry on this platform — local-only, by design), or failed
  // (a registry is reachable but the image did not reach it).
  registryPushStatus?: 'pushed' | 'skipped' | 'failed' | null;
  registryPushTag?: string | null;
  registryPushReason?: string | null;
}

export interface DeploymentListResult {
  deployments: Deployment[];
  pagination: { page: number; limit: number; total: number; pages: number };
}

/**
 * Build configuration for a project.
 * Only buildTarget (monorepo app root) and startupTimeoutSeconds are
 * consumed by the deployment runner — all other fields were dead code
 * that the build providers ignored (they re-derive everything from
 * package.json detection).
 */
export interface BuildConfig {
  buildTarget?: string;
  startupTimeoutSeconds?: number;
  /** The variables a build cannot run without. A deployment missing one fails. */
  requiredEnvVars?: string[];
}

/**
 * Framework detection result returned by POST /deployments/detect.
 * This is the "BuildPlan" — what the platform detected and how it
 * will build the project, shown to the user before they deploy.
 */
export interface BuildPlan {
  framework: string;          // 'next' | 'vite' | 'astro' | 'nuxt' | 'sveltekit' | 'node' | 'static' | 'unknown'
  frameworkLabel: string;     // 'Next.js', 'Vite', 'Astro', etc.
  frameworkVersion?: string;  // e.g. '15.2.0' from package.json
  buildCommand: string;       // 'npm run build'
  startCommand: string;       // 'npx next start'
  outputDirectory: string;    // '.next', 'dist', '.'
  port: number;               // 3000, 4173, 8080, etc.
  runtime: string;            // 'Node 20'
  monorepo?: string;          // 'pnpm' | 'turbo' | 'nx' | undefined
  detectedAt: string;         // ISO timestamp
}

export interface CreateDeploymentInput {
  source?: {
    type: 'git' | 'archive';
    git?: {
      url?: string;
      credentials?: string;
      branch?: string;
      /** The exact commit to build. When set, the build checks out this SHA
       *  instead of the branch tip — CI can rebuild any known commit. */
      sha?: string;
      dockerfilePath?: string;
    };
    archive?: {
      bucketId?: string;
      objectKey?: string;
      dockerfilePath?: string;
    };
  };
  branch?: string;
  commitSha?: string;
  commitMessage?: string;
  /** Environment variables to inject at build and runtime. Overrides project-level env vars. */
  envVars?: Record<string, string>;
  /**
   * Subdomain under {slug}.apps.{platformDomain} to serve this deployment
   * from. The API creates the matching Domain record and points it at the
   * deployment.
   */
  subdomain?: string;
  /** An existing Domain in this project to point at this deployment. */
  domainId?: string;
  /**
   * Where this deployment came from. The API records it on the row:
   * 'git-push' (a push), 'retry' (a re-run of a failed deployment),
   * or 'manual' (the default — a person pressed deploy).
   */
  triggerSource?: 'git-push' | 'manual' | 'retry';
  /** The deployment a retry re-runs: its failed build. */
  retriedFrom?: string;
}

/** One GitHub push the edge saw, and what the platform did with it. */
export interface WebhookDelivery {
  deliveryId: string;
  commitSha: string;
  /** accepted | duplicate_delivery | duplicate_commit | superseded |
   *  branch_mismatch | auto_deploy_off */
  outcome: string;
  processedAt: string;
  /** Present when the delivery was accepted: the build it started. */
  deployment?: {
    id: string;
    status: string;
    error: string | null;
    completedAt: string | null;
  } | null;
}

/** The project's webhook delivery record, newest first. */
export interface WebhookDeliveriesResult {
  deliveries: WebhookDelivery[];
  lastEvent: { outcome: string; commitSha: string; processedAt: string } | null;
  lastDeployedCommit: string | null;
}

export interface DetectInput {
  gitUrl: string;
  branch?: string;
  credentials?: string;
}