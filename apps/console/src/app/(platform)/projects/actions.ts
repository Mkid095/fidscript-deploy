'use server';

import { revalidatePath } from 'next/cache';

import { createProject } from '@/lib/api/projects';
import type { Project, ProjectShape } from '@/lib/api/types';

/**
 * Creating a project.
 *
 * A **server action**, so the call happens on the server with the session
 * cookie — the browser never carries a token, and the shape travels with
 * the project rather than in the page.
 */
/**
 * Only the name is required. A project starts as a plain directory for one
 * application; what it does (its shape) and whether deployment is on are
 * chosen later, from the project itself. The defaults here are neutral:
 * the API makes it a deployment project, the most common shape.
 */
export async function createProjectAction(input: {
  name: string;
  type?: string;
  shape?: ProjectShape;
  deploymentOn?: boolean;
}): Promise<{ project?: Project; error?: string }> {
  try {
    const project = await createProject({
      name: input.name,
      type: input.type ?? 'backend',
      shape: input.shape ?? 'DEPLOYMENT',
      deploymentOn: input.deploymentOn ?? true,
    });
    revalidatePath('/projects');
    return { project };
  } catch (err) {
    return {
      error:
        err instanceof Error
          ? err.message
          : 'The project could not be created.',
    };
  }
}
