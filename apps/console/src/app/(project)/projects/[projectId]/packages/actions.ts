'use server';

import { revalidatePath } from 'next/cache';

import { serverApi as api } from '@/lib/api/server';

/**
 * The registry, at project level.
 *
 * Connecting an account — generated for the project, or the owner's
 * existing one, verified against the registry — and the project's own
 * package choices. The screen says plainly what happened.
 */

export type ConnectRegistryMode = 'generate' | 'connect';

/**
 * Connect a registry account: generate one, or verify an existing one.
 *
 * The registry is a username-and-password world — the name is what signs in,
 * and the email (when given) is where update notices go. Either can be
 * omitted; at least one of name/email is what the platform signs in as.
 */
export async function connectProjectRegistryAction(
  projectId: string,
  mode: ConnectRegistryMode,
  email: string,
  password?: string,
  name?: string,
): Promise<{
  ok?: boolean;
  registryToken?: string;
  tokenNote?: string;
  connection?: unknown;
  error?: string;
}> {
  try {
    const response = await api.post<{
      id: string;
      registryToken?: string;
      tokenNote?: string;
    }>(`/projects/${projectId}/registry/accounts`, {
      mode,
      ...(email ? { email } : {}),
      ...(password ? { password } : {}),
      ...(name ? { name } : {}),
    });
    revalidatePath(`/projects/${projectId}/packages`);
    return {
      ok: true,
      registryToken: response.registryToken,
      tokenNote: response.tokenNote,
    };
  } catch (err) {
    return {
      error: err instanceof Error ? err.message : 'The account could not be connected.',
    };
  }
}

/** Re-check that the connection's credential still opens the registry. */
export async function verifyProjectRegistryConnectionAction(
  projectId: string,
  connectionId: string,
): Promise<{ ok?: boolean; verified?: boolean; reason?: string; error?: string }> {
  try {
    const response = await api.post<{ verified: boolean; reason?: string; at?: string }>(
      `/projects/${projectId}/registry/accounts/${connectionId}/verify`,
    );
    revalidatePath(`/projects/${projectId}/packages`);
    return { ok: true, verified: response.verified, reason: response.reason };
  } catch (err) {
    return {
      error: err instanceof Error ? err.message : 'The connection could not be checked.',
    };
  }
}

/** Disconnect: the project stops using the account; its packages stay. */
export async function disconnectProjectRegistryAction(
  projectId: string,
  connectionId: string,
): Promise<{
  ok?: boolean;
  revoked?: boolean | 'user-side-only';
  note?: string;
  error?: string;
}> {
  try {
    const response = await api.delete<{
      revoked?: boolean | 'user-side-only';
      note?: string;
    }>(`/projects/${projectId}/registry/accounts/${connectionId}`);
    revalidatePath(`/projects/${projectId}/packages`);
    return { ok: true, revoked: response.revoked, note: response.note };
  } catch (err) {
    return {
      error: err instanceof Error ? err.message : 'The account could not be disconnected.',
    };
  }
}

/** The connection's settings: update policy, where notices go. */
export async function setProjectRegistrySettingsAction(
  projectId: string,
  connectionId: string,
  settings: { updatePolicy?: 'MANUAL' | 'NOTIFY' | 'AUTO_COMPAT'; notifyEmail?: string },
): Promise<{ ok?: boolean; error?: string }> {
  try {
    await api.patch(`/projects/${projectId}/registry/accounts/${connectionId}`, settings);
    revalidatePath(`/projects/${projectId}/packages`);
    return { ok: true };
  } catch (err) {
    return {
      error: err instanceof Error ? err.message : 'The settings could not be saved.',
    };
  }
}

/** Assign: the project chooses a package. Nothing is installed yet. */
export async function assignProjectPackageAction(
  projectId: string,
  packageName: string,
  versionRange?: string,
): Promise<{ ok?: boolean; error?: string }> {
  try {
    await api.post(`/projects/${projectId}/registry/packages`, {
      packageName,
      ...(versionRange ? { versionRange } : {}),
    });
    revalidatePath(`/projects/${projectId}/packages`);
    return { ok: true };
  } catch (err) {
    return {
      error: err instanceof Error ? err.message : 'The package could not be assigned.',
    };
  }
}

/** Unassign: the project stops choosing it; the registry keeps it. */
export async function unassignProjectPackageAction(
  projectId: string,
  packageName: string,
): Promise<{ ok?: boolean; error?: string }> {
  try {
    await api.delete(
      `/projects/${projectId}/registry/packages/${encodeURIComponent(packageName)}`,
    );
    revalidatePath(`/projects/${projectId}/packages`);
    return { ok: true };
  } catch (err) {
    return {
      error: err instanceof Error ? err.message : 'The package could not be unassigned.',
    };
  }
}

/**
 * Answer a package notice: add the package to the project, dismiss the
 * question, ignore the package for this project — or take an ignore back.
 */
export async function answerPackageNoticeAction(
  projectId: string,
  noticeId: string,
  answer: 'add' | 'dismiss' | 'ignore' | 'restore',
): Promise<{ ok?: boolean; error?: string }> {
  try {
    await api.post(
      `/projects/${projectId}/registry/notices/${noticeId}/answer`,
      { answer },
    );
    revalidatePath(`/projects/${projectId}/packages`);
    return { ok: true };
  } catch (err) {
    return {
      error: err instanceof Error ? err.message : 'The notice could not be answered.',
    };
  }
}

/** Read the registry now: the same pass the background watcher makes. */
export async function syncProjectRegistryAction(
  projectId: string,
): Promise<{ ok?: boolean; error?: string }> {
  try {
    await api.post(`/projects/${projectId}/registry/sync`);
    revalidatePath(`/projects/${projectId}/packages`);
    return { ok: true };
  } catch (err) {
    return {
      error: err instanceof Error ? err.message : 'The registry could not be read.',
    };
  }
}
