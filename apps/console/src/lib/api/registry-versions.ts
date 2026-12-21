import 'server-only';

import { getRegistryFetchUrl, getRegistryPackage } from './packages';

export const PLATFORM_CLI_PACKAGE = '@fidscript-deploy/cli';
export const MCP_SERVER_PACKAGE = '@fidscript-deploy/mcp-server';

interface CacheEntry {
  version: string | null;
  at: number;
}

/**
 * The registry's own "latest" tags, read live on the server.
 *
 * The numbers a page shows are the registry's answer at render time, so the
 * install lines and version badges stay true without anyone re-shipping a
 * build. The answer is kept for a few minutes (the registry's latest tag
 * moves at publish time, not at page-view time) and one in-flight fetch is
 * shared by every page that asks in the same window.
 */
const CACHE_TTL = 5 * 60_000;
const cache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<string | null>>();

/** The registry's `latest` for one package, or null when it cannot be read. */
export async function getPackageLatestVersion(name: string): Promise<string | null> {
  const hit = cache.get(name);
  if (hit && Date.now() - hit.at < CACHE_TTL) return hit.version;

  const pending = inFlight.get(name);
  if (pending) {
    const version = await pending;
    cache.set(name, { version, at: Date.now() });
    return version;
  }

  const job = (async () => {
    const url = await getRegistryFetchUrl();
    if (!url) return null;
    const pkg = await getRegistryPackage(url, name);
    return pkg?.latest ?? null;
  })();
  inFlight.set(name, job);
  try {
    const version = await job;
    cache.set(name, { version, at: Date.now() });
    return version;
  } finally {
    inFlight.delete(name);
  }
}

/** Both platform packages a page states install instructions for. */
export async function getPlatformPackageVersions(): Promise<{
  cli: string | null;
  mcp: string | null;
}> {
  const [cli, mcp] = await Promise.all([
    getPackageLatestVersion(PLATFORM_CLI_PACKAGE),
    getPackageLatestVersion(MCP_SERVER_PACKAGE),
  ]);
  return { cli, mcp };
}
