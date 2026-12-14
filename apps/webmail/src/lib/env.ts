/**
 * The application's configuration, read once, named for what it is.
 *
 * Every value has a documented default in .env.example. Nothing here is
 * secret-safe — these read process.env directly; the Docker entrypoint
 * injects the secret from the mounted file.
 */

/** The Stalwart HTTP root (its JMAP + admin listener). No trailing slash. */
export function stalwartUrl(): string {
  const raw = process.env.STALWART_URL ?? 'http://fidscript_stalwart:8080';
  return raw.replace(/\/+$/, '');
}

/** The Stalwart recovery-admin credential — server-side only. */
export function stalwartAdmin(): { user: string; pass: string } {
  const user = process.env.STALWART_ADMIN_USER ?? '';
  const pass =
    process.env.STALWART_ADMIN_PASSWORD ??
    process.env.STALWART_ADMIN_TOKEN ??
    '';
  return { user, pass };
}

export function stalwartConfigured(): boolean {
  const { user, pass } = stalwartAdmin();
  return user.length > 0 && pass.length > 0;
}

/** Where the application answers. */
export function baseUrl(): string {
  return process.env.WEBMAIL_BASE_URL ?? 'http://localhost:3100';
}

/**
 * The shared secret that signs the platform's webmail SSO grants. The same
 * value the Fidscript API signs its links with; when it is unset, SSO links
 * cannot be verified, so the /sso route is closed.
 */
export function webmailSsoSecret(): string {
  return (
    process.env.WEBMAIL_SSO_SECRET ??
    process.env.WEBMAIL_SSO_SECRET_FILE ??
    ''
  ).trim();
}

/**
 * The base domain for external mail clients' service hostnames:
 * `imap.<base>` in, `smtp.<base>` out. The Stalwart box publishes all
 * four faces (993 / 465 SSL-TLS, 143 / 587 STARTTLS) on those names,
 * with Let's Encrypt certificates issued and renewed automatically.
 * Empty means "fall back to the account's own domain".
 */
export function mailClientBaseDomain(): string {
  return (process.env.WEBMAIL_MAIL_CLIENT_HOST ?? '').trim();
}
