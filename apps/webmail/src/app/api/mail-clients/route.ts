import { NextResponse } from 'next/server';

import { requireMailbox } from '@/lib/auth/require';
import { mailClientBaseDomain } from '@/lib/env';

/**
 * The settings an external mail client (Outlook, Thunderbird, Apple Mail…)
 * needs to use this account.
 *
 * The service hostnames are the platform's own — `imap.<base>` in,
 * `smtp.<base>` out (base is `WEBMAIL_MAIL_CLIENT_HOST`, or the
 * account's own domain when the deployment does not name one). Stalwart
 * fronts every account on those faces and publishes all four:
 *
 *   SSL/TLS    993 (IMAP) / 465 (SMTP) — implicit TLS, the classic ones
 *   STARTTLS   143 (IMAP) / 587 (SMTP) — plain port, upgrade in-band;
 *              for apps that only know STARTTLS
 *
 * The account's domain does not change the host: Stalwart routes each
 * credential to its own mailbox, so one set of faces serves every
 * domain. The certificates for every face are Let's Encrypt, issued and
 * renewed automatically.
 *
 *   GET /api/mail-clients
 */
export async function GET(request: Request) {
  const context = await requireMailbox(request);
  if (!context) {
    return NextResponse.json({ error: 'Sign in to your mailbox.' }, { status: 401 });
  }
  // The account's domain is the fallback when the deployment does not
  // name a platform base domain.
  const accountDomain = context.session.email.split('@')[1]?.trim().toLowerCase() ?? '';
  const base = mailClientBaseDomain() || accountDomain;
  const imapHost = `imap.${base}`;
  const smtpHost = `smtp.${base}`;
  return NextResponse.json({
    imap: {
      host: imapHost,
      port: 993,
      security: 'SSL/TLS',
      username: context.session.email,
      // The STARTTLS face of the same box: plain 143, upgrade in-band.
      starttls: { host: imapHost, port: 143, security: 'STARTTLS' },
    },
    smtp: {
      host: smtpHost,
      port: 465,
      security: 'SSL/TLS',
      auth: true,
      username: context.session.email,
      starttls: { host: smtpHost, port: 587, security: 'STARTTLS' },
    },
    // The account's own password — the app never writes it down.
    passwordNote: 'Your mailbox password — the one you sign in with here.',
  });
}
