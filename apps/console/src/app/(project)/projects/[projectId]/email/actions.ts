'use server';

import { revalidatePath } from 'next/cache';

import { serverApi as api } from '@/lib/api/server';

/**
 * The project's mail.
 *
 * Domains, mailboxes, aliases, keys and the sending of a message. All of it
 * is the platform's — the console asks, and says plainly what happened.
 */

/** Add a mail domain. The platform answers with the records to set. */
export async function addEmailDomainAction(
  projectId: string,
  domain: string,
): Promise<{
  ok?: boolean;
  domainId?: string;
  steps?: string[];
  error?: string;
}> {
  const name = domain.trim().toLowerCase();
  if (!name) return { error: 'A domain needs a name.' };

  try {
    const response = await api.post<{
      domain: { id: string };
      ownershipToken: string;
      steps: string[];
    }>(`/projects/${projectId}/email/domains`, { domain: name });
    revalidatePath(`/projects/${projectId}/email`);
    return { ok: true, domainId: response.domain.id, steps: response.steps };
  } catch (err) {
    return {
      error:
        err instanceof Error ? err.message : 'The domain could not be added.',
    };
  }
}

/** Check a mail domain's records. */
export async function verifyEmailDomainAction(
  projectId: string,
  domainId: string,
): Promise<{ ok?: boolean; error?: string }> {
  try {
    await api.post(`/projects/${projectId}/email/domains/${domainId}/verify`);
    revalidatePath(`/projects/${projectId}/email`);
    return { ok: true };
  } catch (err) {
    return {
      error:
        err instanceof Error ? err.message : 'The domain could not be checked.',
    };
  }
}

/**
 * The one-click set up.
 *
 * The mail follows the project's own name, and this writes its four records
 * — MX, SPF, DKIM, DMARC — through the project's DNS connection in a single
 * act. The screen then shows which of the four are confirmed.
 */
export async function setupEmailAction(
  projectId: string,
  domain?: string,
): Promise<{ ok?: boolean; status?: string; error?: string }> {
  try {
    const response = await api.post<{
      domain: string;
      status: string;
      mx: boolean;
      spf: boolean;
      dkim: boolean;
      dmarc: boolean;
    }>(`/projects/${projectId}/email/setup`, {
      ...(domain?.trim() ? { domain: domain.trim().toLowerCase() } : {}),
    });
    revalidatePath(`/projects/${projectId}/email`);
    return { ok: true, status: response.status };
  } catch (err) {
    return {
      error:
        err instanceof Error
          ? err.message
          : 'The records could not be set up.',
    };
  }
}

/**
 * Make a mailbox. The password is the one the person brought — or, when
 * they did not, the one the platform minted, returned exactly once.
 * Either way the mail server confirms the sign-in before the answer says
 * the mailbox is ready.
 */
export async function createMailboxAction(
  projectId: string,
  input: {
    domain: string;
    localPart: string;
    password?: string;
    name?: string;
    firstName?: string;
    lastName?: string;
    personalEmail?: string;
    sendOnboarding?: boolean;
  },
): Promise<{
  ok?: boolean;
  error?: string;
  password?: string;
  address?: string;
  message?: string;
  authVerified?: boolean;
  authDetail?: string;
  webmailReady?: boolean;
  onboarding?: { sent: boolean; error?: string };
}> {
  try {
    const res = await api.post<{
      email?: string;
      username?: string;
      password?: string;
      message?: string;
      authVerified?: boolean;
      authDetail?: string;
      webmailReady?: boolean;
      onboarding?: { sent: boolean; error?: string };
    }>(`/projects/${projectId}/email/mailboxes`, {
      domain: input.domain,
      localPart: input.localPart,
      ...(input.password ? { password: input.password } : {}),
      ...(input.name ? { name: input.name } : {}),
      ...(input.firstName ? { firstName: input.firstName } : {}),
      ...(input.lastName ? { lastName: input.lastName } : {}),
      ...(input.personalEmail ? { personalEmail: input.personalEmail } : {}),
      ...(input.sendOnboarding !== undefined
        ? { sendOnboarding: input.sendOnboarding }
        : {}),
    });
    revalidatePath(`/projects/${projectId}/email`);
    return {
      ok: true,
      password: res?.password,
      address: res?.username ?? res?.email,
      message: res?.message,
      authVerified: res?.authVerified,
      authDetail: res?.authDetail,
      webmailReady: res?.webmailReady,
      onboarding: res?.onboarding,
    };
  } catch (err) {
    return {
      error:
        err instanceof Error
          ? err.message
          : 'The mailbox could not be created.',
    };
  }
}

/** Give a mailbox a new password. */
export async function resetMailboxPasswordAction(
  projectId: string,
  mailboxId: string,
  password: string,
): Promise<{
  ok?: boolean;
  error?: string;
  password?: string;
  message?: string;
  authVerified?: boolean;
  authDetail?: string;
}> {
  try {
    // The person's new password — the server sets it on the mailbox, then
    // confirms it actually signs in before it reports the change. The new
    // value comes back once; the old one is not kept.
    const res = await api.post<{
      password?: string;
      message?: string;
      authVerified?: boolean;
      authDetail?: string;
    }>(
      `/projects/${projectId}/email/mailboxes/${mailboxId}/reset-password`,
      {
        password,
      },
    );
    revalidatePath(`/projects/${projectId}/email`);
    return {
      ok: true,
      password: res?.password,
      message: res?.message,
      authVerified: res?.authVerified,
      authDetail: res?.authDetail,
    };
  } catch (err) {
    return {
      error:
        err instanceof Error
          ? err.message
          : 'The password could not be changed.',
    };
  }
}

/** Say the account setup instructions to the holder, again. */
export async function resendOnboardingAction(
  projectId: string,
  mailboxId: string,
): Promise<{
  ok?: boolean;
  error?: string;
  sent?: boolean;
  detail?: string;
}> {
  try {
    const res = await api.post<{ sent?: boolean; error?: string }>(
      `/projects/${projectId}/email/mailboxes/${mailboxId}/resend-onboarding`,
      {},
    );
    revalidatePath(`/projects/${projectId}/email`);
    if (res?.sent) return { ok: true, sent: true };
    return {
      ok: true,
      sent: false,
      detail: res?.error ?? 'The instructions could not be sent.',
    };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? err.message
          : 'The setup instructions could not be sent.',
    };
  }
}

/**
 * A short-lived signed link into webmail, already signed in as this
 * mailbox. The platform keeps no readable mailbox password, so this is the
 * way a person gets into their mail without re-typing it. No revalidation —
 * minting a link changes nothing on the page.
 */
export async function openWebmailSsoAction(
  projectId: string,
  mailboxId: string,
): Promise<{ ok?: boolean; error?: string; url?: string; expiresAt?: number }> {
  try {
    const res = await api.post<{ url?: string; expiresAt?: number }>(
      `/projects/${projectId}/email/mailboxes/${mailboxId}/webmail-sso`,
      {},
    );
    if (res?.url) return { ok: true, url: res.url, expiresAt: res.expiresAt };
    return {
      ok: false,
      error: 'The sign-on link could not be prepared.',
    };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? err.message
          : 'The sign-on link could not be prepared.',
    };
  }
}

/** Remove a mailbox. */
export async function deleteMailboxAction(
  projectId: string,
  mailboxId: string,
): Promise<{ ok?: boolean; error?: string }> {
  try {
    await api.delete(`/projects/${projectId}/email/mailboxes/${mailboxId}`);
    revalidatePath(`/projects/${projectId}/email`);
    return { ok: true };
  } catch (err) {
    return {
      error:
        err instanceof Error
          ? err.message
          : 'The mailbox could not be removed.',
    };
  }
}

/** Make an alias: an address that forwards somewhere else. */
export async function createAliasAction(
  projectId: string,
  input: { domain: string; localPart: string; destination: string },
): Promise<{ ok?: boolean; error?: string }> {
  try {
    // The API expects a `targets` array (the ValidationPipe rejects the
    // old `destination` field as non-whitelisted). The form collects a
    // single external address, so wrap it as an external target.
    await api.post(`/projects/${projectId}/email/aliases`, {
      domain: input.domain,
      localPart: input.localPart,
      targets: [
        {
          type: 'external',
          address: input.destination,
        },
      ],
    });
    revalidatePath(`/projects/${projectId}/email`);
    return { ok: true };
  } catch (err) {
    return {
      error:
        err instanceof Error ? err.message : 'The alias could not be created.',
    };
  }
}

/**
 * Re-point an alias's forwarding. The platform updates its own record and
 * re-keys the mail server's routing at the same time; the alias address
 * itself is untouched.
 */
export async function updateAliasTargetsAction(
  projectId: string,
  aliasId: string,
  input: { targets: Array<{ type: 'mailbox' | 'external' | 'webhook'; address?: string; url?: string; mailboxId?: string }> },
): Promise<{ ok?: boolean; error?: string }> {
  try {
    await api.patch(`/projects/${projectId}/email/aliases/${aliasId}`, input);
    revalidatePath(`/projects/${projectId}/email`);
    return { ok: true };
  } catch (err) {
    return {
      error:
        err instanceof Error
          ? err.message
          : 'The forwarding could not be changed.',
    };
  }
}

/** Remove an alias. */
export async function deleteAliasAction(
  projectId: string,
  aliasId: string,
): Promise<{ ok?: boolean; error?: string }> {
  try {
    await api.delete(`/projects/${projectId}/email/aliases/${aliasId}`);
    revalidatePath(`/projects/${projectId}/email`);
    return { ok: true };
  } catch (err) {
    return {
      error:
        err instanceof Error ? err.message : 'The alias could not be removed.',
    };
  }
}

/** Make a key that sends mail on this project's behalf. */
export async function createEmailKeyAction(
  projectId: string,
  name: string,
): Promise<{ ok?: boolean; key?: string; error?: string }> {
  try {
    const response = await api.post<{
      key?: string;
      apiKey?: { key?: string };
    }>(`/projects/${projectId}/email/api-keys`, { name });
    revalidatePath(`/projects/${projectId}/email`);
    return { ok: true, key: response.key ?? response.apiKey?.key };
  } catch (err) {
    return {
      error: err instanceof Error ? err.message : 'The key could not be made.',
    };
  }
}

/** Remove a key. */
export async function deleteEmailKeyAction(
  projectId: string,
  apiKeyId: string,
): Promise<{ ok?: boolean; error?: string }> {
  try {
    await api.delete(`/projects/${projectId}/email/api-keys/${apiKeyId}`);
    revalidatePath(`/projects/${projectId}/email`);
    return { ok: true };
  } catch (err) {
    return {
      error:
        err instanceof Error ? err.message : 'The key could not be removed.',
    };
  }
}

/** Register a webhook — the place the mail's story is told. */
export async function createWebhookAction(
  projectId: string,
  url: string,
  events: string[],
): Promise<{ ok?: boolean; error?: string }> {
  if (!url.trim()) return { error: 'The webhook needs a URL.' };
  if (events.length === 0)
    return { error: 'It has to be told about something.' };

  try {
    await api.post(`/projects/${projectId}/email/webhooks`, {
      url: url.trim(),
      events,
    });
    revalidatePath(`/projects/${projectId}/email`);
    return { ok: true };
  } catch (err) {
    return {
      error:
        err instanceof Error ? err.message : 'The webhook could not be added.',
    };
  }
}

/** Remove a webhook. */
export async function deleteWebhookAction(
  projectId: string,
  webhookId: string,
): Promise<{ ok?: boolean; error?: string }> {
  try {
    await api.delete(`/projects/${projectId}/email/webhooks/${webhookId}`);
    revalidatePath(`/projects/${projectId}/email`);
    return { ok: true };
  } catch (err) {
    return {
      error:
        err instanceof Error
          ? err.message
          : 'The webhook could not be removed.',
    };
  }
}

/** Where the mail goes when it arrives for an address nobody wrote to. */
export async function setCatchAllAction(
  projectId: string,
  domainId: string,
  input: {
    targetType: 'mailbox' | 'external' | 'webhook';
    targetId?: string;
    targetAddress?: string;
    webhookUrl?: string;
  },
): Promise<{ ok?: boolean; error?: string }> {
  try {
    await api.post(
      `/projects/${projectId}/email/domains/${domainId}/catch-all`,
      input,
    );
    revalidatePath(`/projects/${projectId}/email`);
    return { ok: true };
  } catch (err) {
    return {
      error: err instanceof Error ? err.message : 'The rule could not be set.',
    };
  }
}

/** Send a message, so somebody can see that sending works. */
export async function sendTestEmailAction(
  projectId: string,
  input: { from: string; to: string; subject: string; text: string },
): Promise<{ ok?: boolean; error?: string }> {
  try {
    await api.post(`/projects/${projectId}/email/send`, {
      from: input.from,
      to: input.to,
      subject: input.subject,
      text: input.text,
    });
    revalidatePath(`/projects/${projectId}/email`);
    return { ok: true };
  } catch (err) {
    return {
      error:
        err instanceof Error ? err.message : 'The message could not be sent.',
    };
  }
}
