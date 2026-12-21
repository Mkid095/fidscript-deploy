/**
 * Stalwart JMAP core: HTTP client + raw method call executor.
 *
 * Compatible with Stalwart v0.16.
 *
 * Auth: HTTP Basic using the platform admin token (STALWART_ADMIN_TOKEN).
 * The plaintext is in secrets/stalwart_admin_token.txt.
 *
 * JMAP endpoint: POST http://fidscript_stalwart:8080/jmap/
 *
 * v0.16 capabilities used:
 *   - urn:ietf:params:jmap:core      (Core/echo, Core/get)
 *   - urn:ietf:params:jmap:mail     (Mailbox/get, Email/query, Identity/*)
 *   - urn:ietf:params:jmap:principals (Principal/get, Principal/query)
 *   - urn:stalwart:jmap  (Stalwart extensions — x:Domain/set, x:Account/set)
 *
 * Stalwart docs: https://stalw.art/docs/management/
 * JMAP spec:     https://jmap.io/
 */
import { Injectable, Logger, InternalServerErrorException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AxiosInstance } from 'axios';
import { basicAuthHeader } from '@/common/basic-auth';

export interface JmapResponse {
  sessionState: string;
  methodResponses: Array<[string, Record<string, unknown>, string]>;
}

@Injectable()
export class StalwartJmapService {
  private readonly logger = new Logger(StalwartJmapService.name);
  protected readonly client: AxiosInstance;
  protected readonly accountId = 'd333333'; // fallback admin account ID (truncated from 'admin')

  constructor(protected configService: ConfigService) {
    // Stalwart v0.15.5 uses HTTP Basic auth, NOT Bearer token.
    //
    // The env value is often written with a trailing slash
    // (http://fidscript_stalwart:8080/) — strip it, or the request goes to
    // "//jmap" and Stalwart answers 404 on every call.
    const baseURL =
      this.configService.get('STALWART_JMAP_URL', 'http://fidscript_stalwart:8080').replace(/\/+$/, '') +
      '/jmap';
    //
    // Credentials: the JMAP admin user + its password, the same pair the
    // provider uses (STALWART_JMAP_USER / STALWART_JMAP_PASSWORD). The old
    // `admin:<STALWART_ADMIN_TOKEN>` combination 401s on the v0.16 build,
    // whose recovery admin is the JMAP user, not "admin". When only the
    // token is present it may carry the pair itself ("user:pass"), so the
    // password half is what authenticates.
    // Credentials are read-only. A committed default user/password would
    // outlive a rotation, so both come from env or a mounted secrets file.
    const user = this.configService.get('STALWART_JMAP_USER', '');
    let pass =
      this.configService.get('STALWART_JMAP_PASSWORD', '') ||
      this.readSecretFile('STALWART_JMAP_PASSWORD_FILE');
    if (!pass) {
      const raw = this.configService.get('STALWART_ADMIN_TOKEN', '');
      pass = raw.includes(':') ? raw.split(':').slice(1).join(':') : raw;
    }
    const credentials = basicAuthHeader(user, pass);

    this.client = this.makeClient(baseURL, credentials);
  }

  protected makeClient(baseURL: string, credentials: string): AxiosInstance {
    // Lazily import axios to avoid pulling it in at module load time
    const axios = require('axios') as typeof import('axios');
    return axios.create({
      baseURL,
      headers: {
        'Content-Type': 'application/json',
        // v0.15.5 uses HTTP Basic auth — NOT Bearer token
        Authorization: credentials,
      },
      timeout: 15000,
    });
  }

  /** Read a mounted secrets file (path in the named env var), trimmed. */
  private readSecretFile(envName: string): string {
    const path = process.env[envName];
    if (!path) return '';
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      return require('fs').readFileSync(path, 'utf8').trim();
    } catch {
      return '';
    }
  }

  /**
   * Execute one or more JMAP method calls in a single request.
   *
   * Uses standard JMAP capabilities available in v0.16:
   *   - urn:ietf:params:jmap:core
   *   - urn:ietf:params:jmap:mail
   *   - urn:ietf:params:jmap:principals
   */
  async jmapCall(
    methodCalls: Array<[string, Record<string, unknown>, string?]>,
    using?: string[],
  ): Promise<JmapResponse> {
    const capabilities = using ?? [
      'urn:ietf:params:jmap:core',
      'urn:ietf:params:jmap:mail',
      'urn:ietf:params:jmap:principals',
    ];

    const payload = {
      using: capabilities,
      // Callers may pass either [method, args] (id appended here) or
      // [method, args, id]. Appending a second id produced a 4-element
      // methodCall that Stalwart rejects with `notRequest`.
      methodCalls: methodCalls.map((mc, i) => {
        const id = (mc[2] ?? String(i)) as string;
        return [mc[0], mc[1], id] as [string, Record<string, unknown>, string];
      }),
    };

    try {
      const response = await this.client.post<JmapResponse>('', payload);
      const methodResponses = response.data.methodResponses;

      for (const [methodName, result] of methodResponses) {
        if (
          methodName.endsWith('/error') ||
          (result && (result as Record<string, unknown>).type === 'error')
        ) {
          const error = result as { type: string; description?: string };
          throw new InternalServerErrorException(
            `Stalwart JMAP error in ${methodName}: ${error.description ?? JSON.stringify(error)}`,
          );
        }
      }

      return response.data;
    } catch (err: unknown) {
      if (err instanceof InternalServerErrorException) throw err;
      // Carry the JMAP error body into the message — a bare "status code 400"
      // tells you nothing; the response detail names the invalid call.
      const ax = err as { response?: { status?: number; data?: unknown }; message?: string };
      const base = ax.message ?? String(err);
      const detail = ax.response
        ? ` [${ax.response.status}] ${JSON.stringify(ax.response.data ?? '').slice(0, 600)}`
        : '';
      const sent = methodCalls
        .map((mc) => mc[0])
        .join(',');
      const msg = `${base} (methods: ${sent})${detail}`;
      this.logger.error(`Stalwart JMAP call failed: ${msg}`);
      throw new InternalServerErrorException(`Stalwart JMAP call failed: ${msg}`);
    }
  }

  // ── Domain operations ────────────────────────────────────────────
  // v0.16: domains are first-class JMAP admin objects (`x:Domain/set`,
  // `x:Domain/get`). Stalwart accepts mail for a domain only when it knows
  // the domain, so these must actually create it — the v0.15 "no-op,
  // Stalwart accepts any domain" assumption is wrong on this build.

  async createDomain(domain: string): Promise<{ id: string; name: string }> {
    // Idempotent: fetch the domain list, create only if absent.
    const existing = await this.listDomains();
    const found = existing.find((d) => d.name === domain);
    if (found) return found;
    const res = await this.jmapCall([
      [
        'x:Domain/set',
        { create: { newDomain: { name: domain, isEnabled: true } } },
        'd',
      ],
    ]);
    const created = res.methodResponses.find((r) => r[0] === 'x:Domain/set')?.[1] as {
      created?: Record<string, { id?: string; name?: string }>;
    };
    const rec = created?.created?.newDomain;
    const id = rec?.id ?? domain;
    this.logger.log(`Created Stalwart domain ${domain} (id ${id})`);
    return { id, name: domain };
  }

  async deleteDomain(stalwartDomainId: string): Promise<void> {
    await this.jmapCall([['x:Domain/set', { destroy: [stalwartDomainId] }, 'd']]);
  }

  async listDomains(): Promise<Array<{ id: string; name: string }>> {
    const res = await this.jmapCall([['x:Domain/get', { ids: null }, 'd']]);
    const data = res.methodResponses.find((r) => r[0] === 'x:Domain/get')?.[1] as {
      list?: Array<{ id: string; name: string }>;
    };
    return (data?.list ?? []).map((d) => ({ id: d.id, name: d.name }));
  }
}
