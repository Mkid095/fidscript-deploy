import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { readFileSync } from 'fs';
import {
  instantRequest,
  isRecordNotFound,
  InstantApiError,
  errorMessage,
  safeParse,
} from './instant-api.request';

/** The Instant app, as the dash API returns it. */
export interface InstantApp {
  id: string;
  title: string;
}

/**
 * The client for Instant's dashboard API (`/dash/*`).
 *
 * The server-to-server half of the Instant integration: the platform creates
 * an app for a project, reads it back, and deletes it. The app-facing half —
 * queries, realtime, permissions — is Instant's own SDK.
 *
 * Two credentials are involved, and they are NOT interchangeable:
 *
 * - The **personal access token** (`per_…`) belongs to an Instant *user* and
 *   is what creates apps. The platform holds one for the superuser.
 * - The **admin token** belongs to an *app* and is what manages that app's
 *   schema, permissions and files. The platform generates one per app it
 *   creates, because Instant takes it from the request body.
 */
@Injectable()
export class InstantClientService {
  constructor(private configService: ConfigService) {}

  /**
   * The base URL the platform talks to. The default is the in-network
   * address of the Instant add-on's server, so a request does not bounce
   * out through the edge and back.
   */
  get apiHost(): string {
    const host =
      this.configService.get<string>('INSTANT_API_HOST') ??
      'http://fidscript_instant_server:8888';
    return host.replace(/\/+$/, '');
  }

  /** The URL that browsers and deployed applications connect to. */
  get publicApiHost(): string {
    const host =
      this.configService.get<string>('INSTANT_PUBLIC_API_HOST') ?? this.apiHost;
    return host.replace(/\/+$/, '');
  }

  /** The Instant console, where the operator manages apps and permissions. */
  get dashboardUrl(): string {
    const host = this.configService.get<string>('INSTANT_DASH_HOST') ?? '';
    return host.replace(/\/+$/, '');
  }

  /**
   * The superuser's personal access token.
   *
   * Read from a FILE when one is configured: a token is a secret, and the
   * platform's own secrets are mounted read-only rather than passed through
   * the environment.
   *
   * A file that is not there yet is NOT remembered as "no token" — the
   * installer writes it after the stack is up, and the platform must pick
   * it up without being restarted.
   */
  get superuserToken(): string | null {
    const file = this.configService.get<string>('INSTANT_SUPERUSER_TOKEN_FILE');
    if (file) {
      try {
        const token = readFileSync(file, 'utf8').trim();
        if (token) return token;
      } catch {
        // The file is not there yet — the installer writes it after the
        // stack comes up. Try again on the next call.
      }
    }
    const token = this.configService.get<string>('INSTANT_SUPERUSER_TOKEN');
    return token?.trim() || null;
  }

  /** Whether the platform can create apps at all. */
  isConfigured(): boolean {
    return this.superuserToken !== null;
  }

  /**
   * Create an app.
   *
   * The app id and the admin token are supplied by the caller — Instant reads
   * both out of the request body (`server/src/instant/dash/routes.clj`,
   * `apps-post`) — so the platform ends up holding a full-privilege
   * credential for the app it just created.
   */
  async createApp(appId: string, title: string, adminToken: string): Promise<InstantApp> {
    const body = await instantRequest<{ app: { id: string; title: string } }>(
      this.apiHost,
      'POST',
      '/dash/apps',
      this.superuserToken,
      { title, id: appId, admin_token: adminToken },
    );
    return { id: body.app.id, title: body.app.title };
  }

  /**
   * Read an app back, using the app's own admin token.
   *
   * `GET /dash/apps/:id` accepts either credential: it falls back to the
   * app's admin token when the bearer is not a user. An app that is gone
   * comes back as null — Instant answers that with 400 and
   * `record-not-found`, not with a 404.
   */
  async getApp(appId: string, adminToken: string): Promise<InstantApp | null> {
    try {
      const body = await instantRequest<{ app: { id: string; title: string } }>(
        this.apiHost,
        'GET',
        `/dash/apps/${appId}`,
        adminToken,
      );
      return { id: body.app.id, title: body.app.title };
    } catch (err) {
      if (isRecordNotFound(err, 'app')) return null;
      throw err;
    }
  }

  /**
   * Replace the app's admin token set — the old token stops working the
   * moment this returns. `POST /dash/apps/:id/tokens` deletes and inserts in
   * one transaction (`app-admin-token-model/recreate!`), so there is never a
   * window with two valid tokens.
   */
  async recreateAdminToken(
    appId: string,
    currentAdminToken: string,
    newAdminToken: string,
  ): Promise<{ token: string }> {
    const body = await instantRequest<{ token?: string; admin_token?: string }>(
      this.apiHost,
      'POST',
      `/dash/apps/${appId}/tokens`,
      currentAdminToken,
      { 'admin-token': newAdminToken },
    );
    const token = body.token ?? body.admin_token;
    if (!token) return { token: newAdminToken };
    return { token: String(token) };
  }

  /**
   * The app's schema and attribute table, as the dashboard's "pull" shows
   * them — the shape of the data plane, without its data.
   */
  async schemaPull(appId: string, adminToken: string) {
    return instantRequest<{ schema?: unknown; attrs?: unknown }>(
      this.apiHost,
      'GET',
      `/dash/apps/${appId}/schema/pull`,
      adminToken,
    );
  }

  /** The app's permission rules, as ECL code — the dashboard's "perms pull". */
  async permsPull(appId: string, adminToken: string) {
    return instantRequest<{ perms?: unknown }>(
      this.apiHost,
      'GET',
      `/dash/apps/${appId}/perms/pull`,
      adminToken,
    );
  }

  /**
   * A bulk write: transact a batch of steps against the app, as its admin.
   *
   * The app id rides in a header, not the URL — Instant's admin API reads
   * it from `app-id`, and the permission check resolves the app from the
   * admin token.
   */
  async transact(
    appId: string,
    adminToken: string,
    steps: unknown[],
  ): Promise<{ txId: string }> {
    const res = await fetch(`${this.apiHost}/admin/transact`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'app-id': appId,
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ steps }),
    });
    const text = await res.text();
    const payload = text ? (safeParse(text) as Record<string, unknown>) : {};
    if (!res.ok) {
      throw new InstantApiError(
        res.status,
        errorMessage(payload, res.statusText),
        typeof payload.type === 'string' ? payload.type : undefined,
      );
    }
    return {
      txId: String(
        (payload as { 'tx-id'?: number | string; txId?: string; tx_id?: string })['tx-id'] ??
          (payload as { txId?: string }).txId ??
          (payload as { tx_id?: string }).tx_id ??
          '',
      ),
    };
  }

  /**
   * An admin query. The body is `{ query, … }` — `query` is the read, the
   * same shape the Instant SDK's `db.query` speaks; the app id and the
   * admin token ride in the headers.
   */
  async query(appId: string, adminToken: string, read: unknown, extra?: Record<string, unknown>): Promise<unknown> {
    const res = await fetch(`${this.apiHost}/admin/query`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'app-id': appId,
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ query: read, ...(extra ?? {}) }),
    });
    const text = await res.text();
    const payload = text ? (safeParse(text) as Record<string, unknown>) : {};
    if (!res.ok) {
      throw new InstantApiError(
        res.status,
        errorMessage(payload, res.statusText),
        typeof payload.type === 'string' ? payload.type : undefined,
      );
    }
    return payload;
  }

  /**
   * Delete an app and everything in it.
   *
   * This one needs the SUPERUSER token, not the app's admin token:
   * `DELETE /dash/apps/:id` resolves a *user* from the bearer
   * (`req->app-and-user!` → `req->auth-user!`), and the app's admin token
   * is not a user. The superuser's user is the app's creator — the
   * platform created it with that same token — so it is allowed to delete
   * it.
   *
   * The delete is a soft delete: Instant marks the app for deletion rather
   * than removing the row.
   */
  async deleteApp(appId: string): Promise<void> {
    await instantRequest(this.apiHost, 'DELETE', `/dash/apps/${appId}`, this.superuserToken);
  }
}
