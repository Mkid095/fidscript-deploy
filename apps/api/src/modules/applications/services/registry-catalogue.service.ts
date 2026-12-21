import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '@/prisma/prisma.service';

/** One package the registry holds. */
export interface RegistryPackage {
  name: string;
  version: string;
  description?: string;
}

/** What the package manager screen needs to be useful. */
export interface RegistryCatalogue {
  /** The registry's own address — the console. */
  registryUrl: string;
  /** Where a person gets a token. */
  tokenUrl: string;
  /** The packages anyone may see. */
  packages: RegistryPackage[];
  /** Whether the registry answered. */
  reachable: boolean;
}

/**
 * The package manager — the private npm registry the platform publishes.
 *
 * The console hides the private scopes (@soostori, @nextmavens) from an
 * anonymous visitor, so the packages a page can list are only the public
 * ones; the rest are one token away, and the token page is the way to it.
 */
@Injectable()
export class RegistryCatalogueService {
  private readonly logger = new Logger(RegistryCatalogueService.name);

  constructor(
    private config: ConfigService,
    private prisma: PrismaService,
  ) {}

  /**
   * The scopes this registry holds its own: the deployment's declaration
   * (REGISTRY_MANAGED_SCOPES, space- or comma-separated), the platform's
   * stored scope rules, and the scopes its local catalogue already shows
   * packages under. Everything else in the registry's list is the upstream
   * public mirror — real packages, but not the registry's, and not what a
   * project's registry is for.
   */
  async managedScopes(): Promise<string[]> {
    const fromEnv = (this.config.get<string>('REGISTRY_MANAGED_SCOPES', '') ?? '')
      .split(/[,\s]+/)
      .map((s) => (s.trim().startsWith('@') ? s.trim() : s.trim() ? `@${s.trim()}` : ''))
      .filter(Boolean);

    const rules = await this.prisma.registryScopeAccess.findMany().catch(() => [] as Array<{ scope: string }>);
    const fromRules = rules.map((r) => (r.scope.startsWith('@') ? r.scope : `@${r.scope}`));

    // The scopes the local catalogue already shows packages under: those
    // are the registry's own, whatever the config says.
    const local = await this.readPackages(this.addresses().registryUrl).catch(() => [] as RegistryPackage[]);
    const fromLocal = [
      ...new Set(
        local
          .filter((p) => p.name.startsWith('@'))
          .map((p) => p.name.slice(0, p.name.indexOf('/'))),
      ),
    ];

    return [...new Set([...fromEnv, ...fromRules, ...fromLocal])];
  }

  /** Whether a package is one of the registry's own, by its scope. */
  isManaged(name: string, scopes: string[]): boolean {
    if (!name.startsWith('@')) return false;
    const scope = name.slice(0, name.indexOf('/'));
    return scopes.includes(scope);
  }

  /**
   * The registry's addresses: the console and the token page.
   *
   * The registry host is its OWN address, not a subdomain of the platform
   * (deployment) domain: the operator serves the private npm registry at a
   * host of its choosing (behind its own certificate), and it is not derived
   * from PLATFORM_DOMAIN. REGISTRY_PUBLIC_HOST wins when it is set; a
   * self-hosted install that leaves it unset falls back to registry.<domain>
   * on the platform domain — where Verdaccio is conventionally served.
   *
   * (Previously this derived `registry.${PLATFORM_DOMAIN}`, which, on a stack
   * where the deployment domain is `deploy.<root>`, wrote a host with two
   * extra labels into ~/.npmrc — one that no certificate and no router
   * covers — so every `npm install @fidscript/…` TLS-failed. The host the
   * login links must be one that actually serves the registry.)
   */
  addresses(): { registryUrl: string; tokenUrl: string } {
    const explicit = this.config.get<string>('REGISTRY_PUBLIC_HOST')?.trim();
    const host =
      explicit || `registry.${this.config.get<string>('PLATFORM_DOMAIN', 'fidscript.com')}`;
    const registryUrl = host.startsWith('http') ? host : `https://${host}`;
    return { registryUrl, tokenUrl: `${registryUrl}/-/static/token` };
  }

  /**
   * The registry's console, its token page and the packages anyone may see.
   *
   * A registry that does not answer is reported as unreachable rather than
   * as an empty registry: an operator must be able to tell the two apart.
   *
   * With a token, the catalogue is read as that principal: the registry's
   * own visibility rules are the answer, and a closed scope's packages
   * appear under the account that can reach them.
   */
  async catalogue(options?: { token?: string }): Promise<RegistryCatalogue> {
    const { registryUrl, tokenUrl } = this.addresses();
    try {
      const packages = await this.readPackages(registryUrl, options?.token);
      return { registryUrl, tokenUrl, packages, reachable: true };
    } catch (err) {
      this.logger.warn(
        `Could not read the registry's packages: ${err instanceof Error ? err.message : String(err)}`,
      );
      return { registryUrl, tokenUrl, packages: [], reachable: false };
    }
  }

  /** The package list the registry's console shows, as the caller. */
  private async readPackages(registryUrl: string, token?: string): Promise<RegistryPackage[]> {
    const response = await fetch(`${registryUrl}/-/verdaccio/data/packages`, {
      headers: {
        Accept: 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) {
      throw new Error(`the registry answered ${response.status}`);
    }
    const raw = (await response.json()) as Array<{
      name?: string;
      version?: string;
      description?: string;
    }>;
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((p) => typeof p.name === 'string')
      .map((p) => ({
        name: p.name as string,
        version: p.version ?? '—',
        description: p.description ?? undefined,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * The registry's own package list, as a principal: `/-/all` is the view
   * the registry itself serves, and it answers for the caller — an
   * authenticated caller sees its closed scopes; an anonymous one sees
   * the open ones and the public mirror.
   *
   * The list is then narrowed to the registry's own scopes (managedScopes):
   * the upstream mirror's packages — public, real, and not the registry's
   * — do not read as the registry's holdings, and a project's catalogue
   * must not be told they are.
   */
  async readAll(token?: string): Promise<{ reachable: boolean; packages: RegistryPackage[] }> {
    const { registryUrl } = this.addresses();
    try {
      const response = await fetch(`${registryUrl}/-/all`, {
        headers: {
          Accept: 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        signal: AbortSignal.timeout(30000),
      });
      if (!response.ok) {
        return { reachable: false, packages: [] };
      }
      const raw = (await response.json()) as Record<string, {
        name?: string;
        description?: string;
        'dist-tags'?: Record<string, string>;
      }>;
      const scopes = await this.managedScopes();
      const packages: RegistryPackage[] = Object.entries(raw)
        .filter(([name]) => name !== '-' && this.isManaged(name, scopes))
        .map(([name, entry]) => ({
          name,
          version: entry['dist-tags']?.latest ?? '—',
          description: entry.description ?? undefined,
        }))
        .sort((a, b) => a.name.localeCompare(b.name));
      return { reachable: true, packages };
    } catch (err) {
      this.logger.warn(`Could not read the registry's package list: ${err instanceof Error ? err.message : String(err)}`);
      return { reachable: false, packages: [] };
    }
  }
}
