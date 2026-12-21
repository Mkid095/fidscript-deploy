import { redirect } from 'next/navigation';
import type { ReactNode } from 'react';

import {
  currentSession,
  currentSessionToken,
  sessionCredential,
} from '@/lib/auth/session';

/**
 * The mail area: the guard only. The folder pages carry their own
 * full-screen app; the credential check stays here, one place for all
 * of /mail.
 */
export default async function MailLayout({ children }: { children: ReactNode }) {
  const session = await currentSession();
  if (!session) redirect('/login');
  if (session.kind === 'admin') redirect('/admin');

  const token = await currentSessionToken();
  const cred = token ? sessionCredential(token) : null;
  // The session outlived the credential: a server restart dropped the
  // visit's in-memory mailbox credential (the honest outcome, by design).
  // The reader is still signed in on the cookie — take them back to
  // sign-in with the reason attached, so the screen explains itself.
  if (!cred) redirect('/login?reason=reauth');

  return <>{children}</>;
}
