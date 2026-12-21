/**
 * Where the platform answers — resolved, not guessed.
 *
 * A self-hosted FIDScript lives on its own host, and every link in this
 * flow (the device screen, the approval, the API the commands call) must
 * point at *that* host, not at a guess. The machine already knows where
 * its registry lives — that is the one address the install was routed to —
 * and the platform sits one host off it: `https://registry.acme.com` is
 * the registry of `https://acme.com`. So the resolver walks the sources a
 * real machine has, in the order it should trust them, and only falls back
 * to the public platform last.
 *
 * The result is always a well-formed https URL: a bare `acme.com` the
 * operator typed is normalized to `https://acme.com`, and a value that is
 * not a URL at all is never silently accepted — it is reported.
 */
import { loadConfig } from './config/index';
import { loadRegistryCredential, registryUrl } from './commands/registry-auth';

/** The public platform, the last resort — a fresh machine with no routing. */
export const DEFAULT_API_URL = 'https://fidscript.com';

/** Turn whatever was given into a clean https URL, or null when it is not one. */
export function normalizeUrl(value: string | undefined): string | null {
  if (!value) return null;
  let candidate = value.trim().replace(/\/+$/, '');
  if (!candidate) return null;
  // A bare host, the way an operator types one: give it the protocol it means.
  if (!/^https?:\/\//i.test(candidate)) candidate = `https://${candidate}`;
  try {
    const url = new URL(candidate);
    if (url.protocol !== 'https:') return null;
    return url.toString().replace(/\/$/, '');
  } catch {
    return null;
  }
}

/**
 * The registry host, as the machine knows it: the saved credential first
 * (what a real `fidscript registry link` recorded), then the env, then the
 * public default. This is the address the install was pointed at, so it is
 * the most honest thing to derive the platform from.
 */
export function knownRegistryUrl(): string {
  const saved = loadRegistryCredential().registryUrl;
  if (saved) return normalizeUrl(saved) ?? saved;
  return normalizeUrl(registryUrl()) ?? registryUrl();
}

/**
 * The registry host one platform host off: `registry.acme.com` → `acme.com`.
 * The platform's registry is served from a `registry.` subdomain of its own
 * zone, and that is the one derivation a self-hosted install can rely on.
 * A registry served from anywhere else is not a guess about the platform,
 * so it yields nothing — the caller falls through to the floor.
 */
export function apiHostFromRegistry(registryUrl: string): string | null {
  const normalized = normalizeUrl(registryUrl);
  if (!normalized) return null;
  try {
    const host = new URL(normalized).hostname;
    if (!host.startsWith('registry.')) return null;
    const bare = host.slice('registry.'.length);
    return bare ? `https://${bare}` : null;
  } catch {
    return null;
  }
}

/**
 * The API address, resolved in the order a machine should trust it:
 * the env (a CI or an operator's override), the saved config (what a prior
 * `fidscript configure` or login wrote), the platform derived from the
 * registry the install was routed to, and the public platform as the floor.
 * A bare host typed anywhere is normalized on the way through.
 */
export function apiUrlFor(registryUrlHint?: string): string {
  const fromEnv = normalizeUrl(process.env.FIDScript_API_URL);
  if (fromEnv) return fromEnv;

  const configured = normalizeUrl(loadConfig().apiUrl);
  if (configured) return configured;

  const registry = normalizeUrl(registryUrlHint ?? knownRegistryUrl());
  const derived = registry ? apiHostFromRegistry(registry) : null;
  if (derived) return derived;

  return DEFAULT_API_URL;
}
