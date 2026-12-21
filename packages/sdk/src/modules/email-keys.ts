import { FidscriptClient } from '../client';

/**
 * Email API keys (ek_) — the send keys that back a project's REST email
 * path (`POST /email/send`, the functions' email bridge). C4: the
 * dashboard's key panel as a CLI — mint, list, revoke, and read back the
 * platform-minted default (the one install uses).
 *
 * A created key's plaintext (`rawKey`) is returned ONCE, at create; after
 * that only its hash is stored, so "list" can never show the value — it
 * shows the key's identity, not the credential.
 */
export interface EmailApiKeyCreated {
  id: string;
  name: string;
  /** The ek_ plaintext — shown ONCE, at create. The row stores its
      hash, so this is not recoverable later. */
  key: string;
  scopes: string[];
  dailyLimit: number;
  monthlyLimit: number;
  createdAt: string;
}

export class EmailKeysModule {
  constructor(private client: FidscriptClient) {}

  /**
   * Mint a new ek_ key. `key` is the one-time plaintext; it is NOT
   * recoverable later (the row stores its bcrypt hash).
   */
  async create(
    projectId: string,
    name: string,
    opts?: { scopes?: string[]; dailyLimit?: number; monthlyLimit?: number },
  ): Promise<EmailApiKeyCreated> {
    return this.client.post<EmailApiKeyCreated>(
      `/api/v1/projects/${projectId}/email/api-keys`,
      { name, ...opts },
    );
  }

  async list(projectId: string): Promise<Record<string, unknown>[]> {
    const res = await this.client.get<Record<string, unknown>>(
      `/api/v1/projects/${projectId}/email/api-keys`,
    );
    // The endpoint may answer `{ keys: [...] }` or a bare array, so the
    // CLI never has to know which one it got.
    if (Array.isArray(res)) return res as unknown as Record<string, unknown>[];
    return ((res as { keys?: Record<string, unknown>[] }).keys ?? []) as Record<string, unknown>[];
  }

  /** Revoke by key id (from `list`). The key stops authenticating immediately. */
  async revoke(projectId: string, keyId: string): Promise<unknown> {
    return this.client.delete(
      `/api/v1/projects/${projectId}/email/api-keys/${keyId}`,
    );
  }

  /**
   * The platform-minted default key for the project (the one install
   * uses). Returns `null` when the project has no default yet.
   */
  async getDefault(projectId: string): Promise<{ key?: string; name?: string } | null> {
    const res = await this.client.get<Record<string, unknown> | null>(
      `/api/v1/projects/${projectId}/email/api-keys/default`,
    );
    if (!res) return null;
    const r = res as { defaultKey?: { key?: string; name?: string } };
    return r.defaultKey ?? (res.key ? (res as { key?: string; name?: string }) : null);
  }
}
