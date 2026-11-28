import { NextResponse } from 'next/server';
import { createHmac, timingSafeEqual } from 'crypto';

import {
  stalwartConfigured,
  webmailSsoSecret,
  baseUrl,
} from '@/lib/env';
import {
  SESSION_COOKIE,
  audit,
  createSession,
  stashSessionCredential,
} from '@/lib/auth/session';
import { adminClient } from '@/lib/stalwart/jmap';

/**
 * Sign in through a platform-issued link — the "Open webmail" deep link.
 *
 * The Fidscript platform mints a short-lived, HMAC-signed token that names
 * the exact mailbox (and its Stalwart account). This route proves the token
 * is the platform's and is still fresh, confirms the account exists, and
 * signs the visit in *as that mailbox* — acting through the Stalwart admin
 * credential, because the platform keeps no readable mailbox password.
 *
 * The link is the whole mechanism: one time, sub-minute, bound to one
 * mailbox. A replayed or tampered token fails the signature or the clock
 * and gets no session.
 */

interface SsoPayload {
  v: number;
  email: string;
  accountId: string;
  projectId: string;
  exp: number;
  nonce: string;
}

// The links are single-use within a server's life: the nonce is remembered
// so a copied link cannot open two visits. In-memory, like the rate limiter
// in login — an honest single-node bound.
const usedNonces = new Map<string, number>();

function nonceUsed(nonce: string): boolean {
  const now = Date.now();
  // Drop entries older than the link's own lifetime; keep the set small.
  for (const [key, at] of usedNonces) if (now - at > 5 * 60_000) usedNonces.delete(key);
  if (usedNonces.has(nonce)) return true;
  usedNonces.set(nonce, now);
  return false;
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const token = url.searchParams.get('token') ?? '';
  const body = token.split('.')[0] ?? '';

  const secret = webmailSsoSecret();
  if (!secret) {
    return fail('Webmail sign-on is not configured on this server.');
  }
  if (!stalwartConfigured()) {
    return fail('Webmail sign-on needs the mail server admin credential.');
  }

  let payload: SsoPayload;
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as SsoPayload;
  } catch {
    return fail('That link is not one of ours.');
  }

  // 1. The signature — the token really is the platform's.
  const expected = createHmac('sha256', secret).update(body, 'utf8').digest('hex');
  const given = Buffer.from(token.split('.')[1] ?? '');
  const wanted = Buffer.from(expected);
  if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) {
    return fail('That link is not one we signed.');
  }

  // 2. The clock — the link is not older than its own short life.
  if (typeof payload.exp !== 'number' || Date.now() > payload.exp) {
    return fail('That link has expired. Go back and open it again.');
  }

  // 3. Single use — a copied link cannot open two visits.
  if (!payload.nonce || nonceUsed(payload.nonce)) {
    return fail('That link was already used.');
  }

  // 4. The account still exists at the mail server.
  if (!(await accountExists(payload.accountId))) {
    return fail('That mailbox no longer exists.');
  }

  // Signed in as the mailbox, through the admin credential.
  const tokenValue = await createSession('mailbox', payload.email);
  stashSessionCredential(tokenValue, {
    user: payload.email,
    adminAs: true,
    accountId: payload.accountId,
  });
  const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? '';
  await audit(payload.email, 'auth.sso.login', { accountId: payload.accountId, projectId: payload.projectId }, ip);

  const response = NextResponse.redirect(new URL('/', baseUrl()), 302);
  response.cookies.set(SESSION_COOKIE, tokenValue, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: 30 * 86_400,
  });
  return response;
}

/** The Stalwart admin can look the account up by id; a missing one is a refusal. */
async function accountExists(accountId: string): Promise<boolean> {
  if (!accountId) return false;
  try {
    const result = await adminClient().one<{
      list?: Array<Record<string, unknown>>;
      notFound?: string[];
    }>('x:Account/get', { ids: [accountId], properties: null });
    return (result.list?.length ?? 0) > 0;
  } catch {
    return false;
  }
}

function fail(message: string): NextResponse {
  return NextResponse.redirect(new URL(`/login?sso=${encodeURIComponent(message)}`, baseUrl()), 302);
}
