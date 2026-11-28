import { FidscriptClient } from '../client';

/** The registry, at project level — the project's own slice of the platform's. */

export interface RegistryAccountView {
  id: string;
  name: string;
  email: string;
  source: 'GENERATED' | 'CONNECTED';
  verifiedAt: string | null;
}

export interface RegistryConnectionView {
  id: string;
  account: RegistryAccountView;
  state: string;
  registryUrl: string;
  updatePolicy: 'MANUAL' | 'NOTIFY' | 'AUTO_COMPAT';
  notifyEmail: string | null;
  lastVerifiedAt: string | null;
  lastCatalogueSyncAt: string | null;
}

export interface ProjectRegistryOverview {
  registryUrl: string;
  tokenUrl: string;
  connections: RegistryConnectionView[];
  assignments: {
    total: number;
    bySyncState: Record<string, number>;
    updatesAvailable: number;
    packages: Array<{
      packageName: string;
      installedVersion: string | null;
      latestVersion: string | null;
      desiredVersionRange: string | null;
      syncState: string;
      lastError: string | null;
    }>;
  };
  notices: { pending: number; byKind: Record<string, number> };
  revocation: 'supported' | 'user-side-only';
}

export interface CataloguePackage {
  name: string;
  scope: string;
  latestVersion: string;
  description?: string;
  assigned: boolean;
  installedVersion: string | null;
  desiredVersionRange: string | null;
  syncState: string | null;
}

export interface CatalogueResult {
  reachable: boolean;
  registryUrl: string;
  packages: CataloguePackage[];
  note?: string;
}

/**
 * The registry's configuration for the project — the answer an agent asks
 * for when told "use the Fidscript registry for this project". The token
 * is a name, not a value: the variable it lives in, and nothing more.
 */
export interface RegistryConfiguration {
  registryUrl: string;
  scope: string;
  scopeRegistryLine: string;
  authTokenLine: string;
  tokenEnvVar: string;
  rules: string[];
}

export class RegistryModule {
  constructor(private client: FidscriptClient) {}

  /** The project's registry: connections, assignments, notices, policy. */
  status(projectId: string): Promise<ProjectRegistryOverview> {
    return this.client.get<ProjectRegistryOverview>(
      `/api/v1/projects/${projectId}/registry`,
    );
  }

  /** What the registry holds, with the project's choices marked. */
  catalogue(
    projectId: string,
    options?: { scope?: string; query?: string },
  ): Promise<CatalogueResult> {
    const params: Record<string, unknown> = {};
    if (options?.scope) params.scope = options.scope;
    if (options?.query) params.q = options.query;
    return this.client.get<CatalogueResult>(
      `/api/v1/projects/${projectId}/registry/catalogue`,
      params,
    );
  }

  /**
   * The configuration the machine — or the agent — runs with. Assembled
   * from the project's own facts: its scope, the registry's address, the
   * variable the token lives in. The value of the token is never part of
   * the answer.
   */
  async configuration(projectId: string): Promise<RegistryConfiguration> {
    const overview = await this.status(projectId);
    const project = await this.client.get<{ slug: string; name: string }>(
      `/api/v1/projects/${projectId}`,
    );
    const scope = `@${project.slug}`;
    const host = overview.registryUrl.replace(/^https?:\/\//, '');
    const tokenEnvVar = 'FIDSCRIPT_REGISTRY_TOKEN';
    return {
      registryUrl: overview.registryUrl,
      scope,
      scopeRegistryLine: `${scope}:registry=${overview.registryUrl}`,
      authTokenLine: `//${host}/:_authToken=\${${tokenEnvVar}}`,
      tokenEnvVar,
      rules: [
        `Install with the project's package manager, pointed at ${overview.registryUrl}.`,
        `The registry token lives in the environment as ${tokenEnvVar}; it is never committed, printed, or written into a file, instruction document, or generated code.`,
        `Do not install private packages that are not assigned to this project without the owner's approval.`,
        'Do not publish without the owner’s authorization: publishing is a registry act, not a build step.',
        'An update to an assigned package ships with the next deployment the owner starts; nothing here deploys by itself.',
      ],
    };
  }
}
