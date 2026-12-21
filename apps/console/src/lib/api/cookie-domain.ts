import 'server-only';

/**
 * The `Domain` attribute for the platform's session cookies.
 *
 * Without it, a cookie is **host-only**: sent back to exactly the host that
 * set it. The platform's front door is the apex domain, but the API, the data
 * plane and the product surface live on `*.fidscript.com` subdomains, so a
 * host-only cookie means "sign in on the apex, then sign in again on every
 * subdomain." Setting `Domain` to the platform's parent domain makes one
 * login span the whole family.
 *
 * The value comes from two places, in order:
 *   1. `COOKIE_DOMAIN` — explicit, set per deployment (`.fidscript.com`).
 *   2. derived from the request host — host `a.b.example.com` → `.example.com`.
 *     Two labels or fewer (a bare apex) yields no Domain attribute, i.e. the
 *     current host-only behaviour, so a single-domain install is unchanged.
 */

const env = process.env;

function registrableDomain(host: string | null | undefined): string | undefined {
  if (!host) return undefined;
  // An IP or `localhost` is not a domain to share a cookie across.
  if (/^\d+$/.test(host.split(':')[0]) || host.startsWith('localhost')) return undefined;
  const clean = host.split(':')[0].toLowerCase();
  const labels = clean.split('.').filter(Boolean);
  // Two labels (a bare apex) yields the host itself — `Domain=fidscript.com`
  // — which is the widest safe scope: the apex and every subdomain. Three or
  // more yields `.example.com` for `a.b.example.com`. Fewer than two labels
  // (a single label is not a domain) stays host-only.
  if (labels.length === 2) return clean;
  if (labels.length > 2) return `.${labels.slice(-2).join('.')}`;
  return undefined;
}

/**
 * The cookie `Domain` value, or undefined to stay host-only.
 *
 * @param host the incoming request's host, when the caller has one
 *   (route handler, middleware). Server actions do not, and rely on the
 *   explicit env instead.
 */
export function cookieDomain(host?: string): string | undefined {
  const explicit = env.COOKIE_DOMAIN;
  if (explicit) return explicit.startsWith('.') ? explicit : `.${explicit}`;
  return registrableDomain(host);
}
