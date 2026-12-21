'use server';

import { revalidatePath } from 'next/cache';

import { serverApi as api } from '@/lib/api/server';
import { currentUser } from '@/lib/api/platform';

/**
 * The account.
 *
 * The name, the sessions, and the second factor. All of it is the
 * platform's — the console asks.
 */

/** Change the name the platform shows beside everything you do. */
export async function updateNameAction(
  name: string,
): Promise<{ ok?: boolean; error?: string }> {
  const trimmed = name.trim();
  if (!trimmed) return { error: 'Tell us what to call you.' };

  try {
    await api.patch('/auth/me', { name: trimmed });
    revalidatePath('/settings');
    return { ok: true };
  } catch (err) {
    return {
      error:
        err instanceof Error ? err.message : 'The name could not be saved.',
    };
  }
}

/** End one session — the one on another machine, or an old one. */
export async function revokeSessionAction(
  sessionId: string,
): Promise<{ ok?: boolean; error?: string }> {
  try {
    await api.delete(`/auth/sessions/${sessionId}`);
    revalidatePath('/settings');
    return { ok: true };
  } catch (err) {
    return {
      error:
        err instanceof Error ? err.message : 'The session could not be ended.',
    };
  }
}

/**
 * End every session except this one — the agent's old curl sessions, the
 * machine that was lost — in one press, with the session doing the asking
 * left alive.
 */
export async function revokeOtherSessionsAction(): Promise<{
  ok?: boolean;
  revoked?: number;
  error?: string;
}> {
  try {
    const result = await api.delete<{ success: boolean; revoked: number }>(
      '/auth/sessions/others',
    );
    revalidatePath('/settings');
    return { ok: true, revoked: result.revoked };
  } catch (err) {
    return {
      error:
        err instanceof Error
          ? err.message
          : 'The other sessions could not be ended.',
    };
  }
}

/**
 * Connect the GitHub account.
 *
 * The token is checked against GitHub before it is kept, and it is stored
 * encrypted — the platform never shows it again.
 */
export async function connectGithubAction(
  token: string,
): Promise<{ ok?: boolean; username?: string; error?: string }> {
  if (!token.trim()) return { error: 'The token is needed.' };

  try {
    const response = await api.post<{ username?: string }>(
      '/users/me/github/token',
      {
        token: token.trim(),
      },
    );
    revalidatePath('/settings/integrations');
    return { ok: true, username: response.username };
  } catch (err) {
    return {
      error:
        err instanceof Error
          ? err.message
          : 'The account could not be connected. The token may be wrong, or it may not have the repository scope.',
    };
  }
}

/** Let the GitHub account go. The token goes with it. */
export async function disconnectGithubAction(): Promise<{
  ok?: boolean;
  error?: string;
}> {
  try {
    await api.delete('/users/me/github/disconnect');
    revalidatePath('/settings/integrations');
    return { ok: true };
  } catch (err) {
    return {
      error:
        err instanceof Error
          ? err.message
          : 'The account could not be disconnected.',
    };
  }
}

/** Make a key that acts as you. It is shown once. */
export async function createApiKeyAction(
  name: string,
  options?: { permissions?: string[]; expiresAt?: string },
): Promise<{ ok?: boolean; key?: string; id?: string; error?: string }> {
  const trimmed = name.trim();
  if (!trimmed) return { error: 'The key needs a name.' };

  try {
    const response = await api.post<{
      key?: string;
      apiKey?: { key?: string; id?: string };
    }>('/auth/api-keys', {
      name: trimmed,
      ...(options?.permissions?.length
        ? { permissions: options.permissions }
        : {}),
      ...(options?.expiresAt ? { expiresAt: options.expiresAt } : {}),
    });
    revalidatePath('/settings/api-keys');
    return {
      ok: true,
      key: response.key ?? response.apiKey?.key,
      id: response.apiKey?.id,
    };
  } catch (err) {
    return {
      error: err instanceof Error ? err.message : 'The key could not be made.',
    };
  }
}

/** End a key. Whatever it was doing stops working. */
export async function revokeApiKeyAction(
  keyId: string,
): Promise<{ ok?: boolean; error?: string }> {
  try {
    await api.delete(`/auth/api-keys/${keyId}`);
    revalidatePath('/settings/api-keys');
    return { ok: true };
  } catch (err) {
    return {
      error:
        err instanceof Error ? err.message : 'The key could not be revoked.',
    };
  }
}

/**
 * Link the registry account: one login reaches both the platform and the
 * npm registry. The token is shown once, for the terminal.
 */
export async function registryLinkAction(): Promise<{
  ok?: boolean;
  token?: string;
  error?: string;
}> {
  try {
    const result = await api.post<{
      registryUrl: string;
      registryUser: string;
      registryToken: string;
    }>('/auth/registry/link');
    revalidatePath('/settings/api-keys');
    return { ok: true, token: result.registryToken };
  } catch (err) {
    return {
      error:
        err instanceof Error
          ? err.message
          : 'The registry account could not be linked.',
    };
  }
}

/** Forget the link. The remote account and any tokens already handed out keep working. */
export async function registryUnlinkAction(): Promise<{
  ok?: boolean;
  error?: string;
}> {
  try {
    await api.delete('/auth/registry');
    revalidatePath('/settings/api-keys');
    return { ok: true };
  } catch (err) {
    return {
      error:
        err instanceof Error
          ? err.message
          : 'The registry link could not be removed.',
    };
  }
}

/** Let an agent reach the platform through one of your keys. */
export async function mcpToggleAction(
  keyId: string,
  enabled: boolean,
): Promise<{ ok?: boolean; error?: string }> {
  try {
    await api.post(`/mcp/keys/${keyId}/${enabled ? 'enable' : 'disable'}`);
    revalidatePath('/settings/api-keys');
    return { ok: true };
  } catch (err) {
    return {
      error:
        err instanceof Error
          ? err.message
          : 'MCP could not be changed for this key.',
    };
  }
}

/** Narrow which MCP tools a key may reach. An empty list is all of them. */
export async function mcpScopesAction(
  keyId: string,
  scopes: string[],
): Promise<{ ok?: boolean; error?: string }> {
  try {
    await api.patch(`/mcp/keys/${keyId}/scopes`, { scopes });
    revalidatePath('/settings/api-keys');
    return { ok: true };
  } catch (err) {
    return {
      error:
        err instanceof Error
          ? err.message
          : 'The MCP scopes could not be saved.',
    };
  }
}

/**
 * Begin turning two-factor on.
 *
 * The API answers with the secret and the otpauth URL — the URL is what
 * the authenticator app reads, and it is shown once.
 */
export async function startMfaSetupAction(): Promise<{
  ok?: boolean;
  secret?: string;
  otpauthUrl?: string;
  error?: string;
}> {
  try {
    const response = await api.post<{ secret: string; otpauthUrl: string }>(
      '/auth/mfa/setup',
      {},
    );
    return {
      ok: true,
      secret: response.secret,
      otpauthUrl: response.otpauthUrl,
    };
  } catch (err) {
    return {
      error:
        err instanceof Error
          ? err.message
          : 'The second factor could not be set up. It needs your password to be confirmed again.',
    };
  }
}

/** Confirm the first code, and two-factor is on. */
export async function enableMfaAction(
  code: string,
): Promise<{ ok?: boolean; error?: string }> {
  try {
    await api.post('/auth/mfa/verify', { code: code.trim() });
    revalidatePath('/settings');
    return { ok: true };
  } catch (err) {
    return {
      error: err instanceof Error ? err.message : 'That code was not accepted.',
    };
  }
}

/** Turn two-factor off. It needs the password, or a code from the app. */
export async function disableMfaAction(input: {
  password?: string;
  code?: string;
}): Promise<{ ok?: boolean; error?: string }> {
  try {
    await api.post('/auth/mfa/disable', {
      ...(input.password ? { password: input.password } : {}),
      ...(input.code ? { code: input.code.trim() } : {}),
    });
    revalidatePath('/settings');
    return { ok: true };
  } catch (err) {
    return {
      error:
        err instanceof Error
          ? err.message
          : 'The second factor could not be turned off.',
    };
  }
}

/** A fresh set of recovery codes. They are shown once. */
export async function newRecoveryCodesAction(): Promise<{
  ok?: boolean;
  codes?: string[];
  error?: string;
}> {
  try {
    const response = await api.post<{
      recoveryCodes?: string[];
      codes?: string[];
    }>('/auth/mfa/recovery-codes', {});
    revalidatePath('/settings');
    return { ok: true, codes: response.recoveryCodes ?? response.codes ?? [] };
  } catch (err) {
    return {
      error:
        err instanceof Error ? err.message : 'The codes could not be made.',
    };
  }
}

/**
 * Open a registry scope for anonymous reads — or close it again.
 *
 * The rule is written into the registry's own config, and the registry is
 * restarted to honour it: a few seconds, and installs through it pause
 * while it comes back.
 */
export async function setScopeAccessAction(
  scope: string,
  anonymousRead: boolean,
): Promise<{ ok?: boolean; error?: string }> {
  try {
    await api.post('/applications/package-manager/scopes/access', {
      scope,
      anonymousRead,
    });
    revalidatePath('/settings/applications');
    return { ok: true };
  } catch (err) {
    return {
      error:
        err instanceof Error
          ? err.message
          : 'The scope access rule could not be saved.',
    };
  }
}

/**
 * The device link — a terminal waiting for a key.
 *
 * The approval is the act: the person signs in (the whole of the check on
 * the code face — there is no email to type), and chooses the permission:
 * all of it, or the specific scopes. The minted key is delivered to the
 * waiting terminal through the link; it is not shown here, and is not
 * shown a second time anywhere.
 */
export async function approveDeviceLinkAction(
  target: { code?: string; key?: string },
  input: { scopes?: string[]; expiresDays?: number },
): Promise<{ ok?: boolean; error?: string }> {
  try {
    await api.post('/auth/device-link/approve', {
      ...(target.code ? { code: target.code } : {}),
      ...(target.key ? { key: target.key } : {}),
      ...(input.scopes?.length ? { scopes: input.scopes } : {}),
      ...(input.expiresDays ? { expiresDays: input.expiresDays } : {}),
    });
    revalidatePath('/device-link');
    revalidatePath('/settings/integrations');
    return { ok: true };
  } catch (err) {
    return {
      error: err instanceof Error ? err.message : 'The link could not be approved.',
    };
  }
}

/**
 * The person's "no" on the screen: spend the code so the terminal's next
 * poll says access_denied, and the code is spent either way.
 */
export async function denyDeviceLinkAction(
  target: { code?: string; key?: string },
): Promise<{ ok?: boolean; error?: string }> {
  try {
    await api.post('/auth/device-link/deny', {
      ...(target.code ? { code: target.code } : {}),
      ...(target.key ? { key: target.key } : {}),
    });
    revalidatePath('/device-link');
    revalidatePath('/settings/integrations');
    return { ok: true };
  } catch (err) {
    return {
      error: err instanceof Error ? err.message : 'The request could not be cancelled.',
    };
  }
}

/**
 * Open a device link from the dashboard — the same link a `fidscript login`
 * in the terminal would open, so the two meet in the middle. The address
 * the terminal should be pointed at comes back here; copying it over is the
 * whole of the hand-off.
 */
export async function startDeviceLinkAction(): Promise<{
  ok?: boolean;
  error?: string;
  approvalUrl?: string;
  email?: string;
  expiresAt?: string;
}> {
  try {
    // The link is for *this* account's email — the approval is bound to it.
    const user = await currentUser();
    const response = await api.post<{
      linkKey: string;
      email: string;
      approvalUrl: string;
      expiresAt: string;
    }>('/auth/device-link', { email: user.email });
    revalidatePath('/settings/integrations');
    return {
      ok: true,
      approvalUrl: response.approvalUrl,
      email: response.email,
      expiresAt: response.expiresAt,
    };
  } catch (err) {
    return {
      error: err instanceof Error ? err.message : 'The link could not be opened.',
    };
  }
}
