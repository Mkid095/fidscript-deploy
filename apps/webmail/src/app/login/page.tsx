'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowLeft, Lock, Mail } from 'lucide-react';

import { Brand } from '@/components/brand';
import { ThemeToggle } from '@/components/theme-toggle';
import {
  Button,
  Card,
  ErrorState,
  PasswordInput,
  TextInput,
} from '@/components/ui';

const REMEMBERED_EMAIL_KEY = 'fidscript_remembered_email';

/**
 * Sign in — the FIDScript-branded door to the platform.
 *
 * The concept the design built (the mark, the word, the warm wash, the
 * floating card) on the platform's own tokens and kit, wired to the
 * real gate: the platform admin's credentials, or a mailbox's own
 * (verified against Stalwart, not stored here). The answer comes back
 * as a session cookie; the screen moves to the dashboard, or stays and
 * says why.
 *
 * "Forgot password" is not a flow the server can run — mailboxes are
 * provisioned by the admin — so it says exactly that, the way the
 * design's card does, instead of faking an email on its way out.
 */
export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(false);
  const [busy, setBusy] = useState(false);
  const [forgotMode, setForgotMode] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // The last identifier, when it was kept: a convenience, not a
  // credential — the password is never remembered.
  useEffect(() => {
    try {
      const remembered = window.localStorage.getItem(REMEMBERED_EMAIL_KEY);
      if (remembered) {
        setEmail(remembered);
        setRememberMe(true);
      }
    } catch {
      // storage blocked — the form still signs in
    }
  }, []);

  // A sign-on link that did not check out (expired, reused, or not ours)
  // lands here with its reason — said, not swallowed. A re-sign-in after a
  // server restart lands here with reason=reauth: the session is still
  // valid, only the visit's in-memory mailbox password was dropped, and the
  // reader is told that plainly instead of meeting a bare door.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const sso = params.get('sso');
    if (sso) setError(sso);
    if (params.get('reason') === 'reauth') {
      setNotice(
        'This server restarted while you were signed in. Your sign-in still ' +
          'holds — only the mailbox password your visit was reading with did ' +
          'not survive the restart. Enter it once more and you are straight ' +
          'back where you were.',
      );
    }
  }, []);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const response = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    if (response.ok) {
      try {
        if (rememberMe && email.trim()) {
          window.localStorage.setItem(REMEMBERED_EMAIL_KEY, email.trim());
        } else {
          window.localStorage.removeItem(REMEMBERED_EMAIL_KEY);
        }
      } catch {
        // storage blocked — the session still stands
      }
      router.push('/');
      router.refresh();
      return;
    }
    const body = (await response.json().catch(() => null)) as {
      error?: string;
    } | null;
    setError(body?.error ?? 'Sign in did not work. Try again.');
    setBusy(false);
  }

  return (
    <div className="relative flex min-h-dvh flex-col overflow-hidden bg-canvas">
      {/* The warm wash: the concept's backdrop as the platform's own
          tokens — the accent's tint, so a person who knows the console
          knows this door without being told. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-gradient-to-br from-accent-soft/80 via-transparent to-transparent dark:from-accent-soft/30"
      />

      <header className="relative z-10 flex flex-shrink-0 items-center justify-between border-b border-rail/60 px-4 py-4 sm:px-6">
        <Brand href="/" />
        <ThemeToggle />
      </header>

      <main className="relative z-10 grid flex-1 items-center gap-10 px-4 py-10 sm:px-6 lg:grid-cols-[minmax(0,1fr)_440px] lg:gap-16 lg:px-10">
        {/* The brand's own words, the left of the door. */}
        <section className="mx-auto max-w-md lg:mx-0 lg:mt-4 lg:pt-6">
          <h1 className="text-balance font-display text-3xl font-bold leading-tight tracking-tight text-text sm:text-4xl lg:text-[42px]">
            Welcome to{' '}
            <span className="text-accent">FIDScript</span> Mail
          </h1>
          <p className="mt-3 text-base text-text-muted sm:text-lg">
            Your domains, your mail, your hardware.
          </p>
          <div aria-hidden="true" className="mt-5 h-[3px] w-14 rounded-full bg-accent" />
          <ul className="mt-6 space-y-2.5 text-sm text-text-muted">
            <li className="flex items-center gap-2.5">
              <Mail
                aria-hidden="true"
                className="h-4 w-4 shrink-0 text-accent"
              />
              Mailboxes on your own infrastructure
            </li>
            <li className="flex items-center gap-2.5">
              <Lock
                aria-hidden="true"
                className="h-4 w-4 shrink-0 text-accent"
              />
              DKIM, SPF and DMARC on every domain
            </li>
          </ul>
        </section>

        {/* The card: one form, two kinds of credential. */}
        <section className="mx-auto w-full max-w-[420px] lg:justify-self-end">
          <Card className="panel-enter p-6 sm:p-8">
            {/* The crest: the mark and the word, the card's one piece of
                brand — the same unit the console's bar carries. */}
            <div className="mb-6 flex flex-col items-center text-center">
              <Brand href="/" label="FIDScript" />
              <h2 className="mt-4 font-display text-xl font-bold tracking-tight text-text">
                {forgotMode ? 'Password recovery' : 'Sign in to your account'}
              </h2>
              <p className="mt-1 text-sm text-text-muted">
                {forgotMode
                  ? 'Restore access to your FIDScript mailbox.'
                  : 'The platform admin, or your own mailbox.'}
              </p>
            </div>

            {notice ? (
              <div
                role="note"
                className="mb-4 rounded-lg border border-accent/40 bg-accent/5 px-4 py-3"
              >
                <p className="text-sm font-medium text-accent">
                  A quick re-sign-in
                </p>
                <div className="mt-1 text-xs leading-relaxed text-text-muted">
                  {notice}
                </div>
              </div>
            ) : null}

            {error ? <ErrorState message={error} /> : null}

            {forgotMode ? (
              <div className="space-y-5">
                <div className="rounded-lg border border-rail bg-surface-2 p-4 text-xs leading-relaxed text-text-muted dark:border-rail">
                  <p className="font-semibold text-text">
                    Administrator-managed mailbox access
                  </p>
                  <p className="mt-1.5">
                    Mailboxes are provisioned by your workspace
                    administrator. Contact your domain administrator to
                    issue a temporary password reset, or update your
                    password from Account Settings once signed in.
                  </p>
                </div>
                <Button
                  type="button"
                  variant="primary"
                  onClick={() => {
                    setForgotMode(false);
                    setError(null);
                  }}
                  className="w-full gap-2"
                >
                  <ArrowLeft className="h-4 w-4" />
                  Back to sign in
                </Button>
              </div>
            ) : (
              <form onSubmit={submit} className="space-y-4">
                <div className="relative">
                  <TextInput
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="Email address"
                    autoComplete="username"
                    className="pl-10"
                    required
                  />
                  <Mail
                    aria-hidden="true"
                    className="pointer-events-none absolute left-3.5 top-1/2 h-[18px] w-[18px] -translate-y-1/2 text-text-dim"
                  />
                </div>
                <PasswordInput
                  label="Password"
                  placeholder="Password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="current-password"
                  required
                />

                <div className="flex items-center justify-between gap-3 text-xs">
                  <label className="inline-flex cursor-pointer select-none items-center gap-2 text-text-muted">
                    <input
                      type="checkbox"
                      checked={rememberMe}
                      onChange={(e) => setRememberMe(e.target.checked)}
                      className="h-4 w-4 rounded border-rail accent-[#f2611d] dark:border-rail-light"
                    />
                    <span>Remember me</span>
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setForgotMode(true);
                      setError(null);
                    }}
                    className="whitespace-nowrap font-medium text-accent hover:text-accent-hover hover:underline"
                  >
                    Forgot password?
                  </button>
                </div>

                <Button
                  type="submit"
                  variant="primary"
                  loading={busy}
                  className="w-full"
                >
                  {busy ? 'Signing in…' : 'Sign in'}
                </Button>
              </form>
            )}
          </Card>
          <p className="mt-6 text-center text-xs text-text-dim">
            The mail platform, on your own hardware.
          </p>
        </section>
      </main>
    </div>
  );
}
