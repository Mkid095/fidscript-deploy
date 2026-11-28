'use server';

import { revalidatePath } from 'next/cache';

import { provisionInstantApp } from '@/lib/api/project';

/**
 * Give the project its application backend.
 *
 * The platform asks Instant for an app and keeps the credential; the
 * screen that shows the app is the one the person is on, and the
 * screens that read the configuration are re-read too.
 */
export async function provisionInstantAppAction(
  projectId: string,
): Promise<{ ok?: boolean; error?: string }> {
  try {
    await provisionInstantApp(projectId);
    revalidatePath(`/projects/${projectId}/backend`);
    revalidatePath(`/projects/${projectId}/connect`);
    revalidatePath(`/projects/${projectId}/overview`);
    return { ok: true };
  } catch (err) {
    return {
      error:
        err instanceof Error
          ? err.message
          : 'The backend could not be created.',
    };
  }
}
