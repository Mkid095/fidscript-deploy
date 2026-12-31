import 'server-only';

import { serverApi as api } from './server';
import type { Project, ProjectShape } from './types';

/**
 * The projects.
 *
 * The shape is what the project's menu is derived from, so it travels with
 * the project — never in a browser.
 */

/** The projects the signed-in person can reach. */
export async function listProjects(): Promise<Project[]> {
  const response = await api.get<{ projects: Project[] }>('/projects');
  return response.projects;
}

/** Creates a project. */
export async function createProject(input: {
  name: string;
  type: string;
  description?: string;
  /** What the project is for. */
  shape?: ProjectShape;
  /** Whether the deployment service is on for it. */
  deploymentOn?: boolean;
}): Promise<Project> {
  return api.post<Project>('/projects', input);
}

/**
 * The projects, and what each of them is doing.
 *
 * The list is the platform's own; the counts and the sparkline are read
 * per project, so the page says what is true about each one rather than
 * only what its name is.
 */
export interface ProjectSummary {
  project: Project;
  deployments: number;
  running: number;
  domains: number;
  databases: number;
  /** The project's activity over the last day — one point an hour. */
  /** When a deployment of this project last succeeded. */
  lastDeployAt?: string | null;
  activity: number[];
}

export async function getProjectSummaries(
  limit = 24,
): Promise<ProjectSummary[]> {
  // One batched call instead of a per-project fan-out. The old shape issued
  // ~4 requests per project (deployments + domains + databases + a Loki
  // activity read), which on the constrained host stalled post-login loads.
  // The per-project request "activity" sparkline is not in this batch — it is
  // an on-demand read, deliberately off the landing page's critical path.
  try {
    const summaries = await api.get<ProjectSummary[]>(
      `/projects/summaries?limit=${limit}`,
    );
    return summaries ?? [];
  } catch {
    return [];
  }
}
