'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';

import { browserApi } from '@/lib/api/browser';
import { CodeInput } from '@/components/ui/code-input';
import { PasswordInput } from '@/components/ui/password-input';
import { RegisterForm } from '@/components/auth/register-form';

type AuthMode = 'password' | 'code' | 'signup';

/**
 * The sign-in card of the new design: one card, three ways in.
 *
 * Password, the old way. A six-digit code, the passwordless one — the
 * platform emails the code and signs the person in with it. Creating the
 * account, on the third tab. The session comes back in **cookies** — the
 * proxy takes the tokens out of the body — so this card never holds a
 * credential.
 *
 * The two things dropped from the design on purpose: the sample-code
 * shortcut and the GitHub button. There is no endpoint behind either.
 */
export function LoginCard() {
  const router = useRouter();
  const params = useSearchParams();
  const next = params.get('next') ?? '/overview';

  const [mode, setMode] = React.useState<AuthMode>('password');
  const [email, setEmail] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [code, setCode] = React.useState('');
  const [codeSent, setCodeSent] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  const switchMode = (nextMode: AuthMode) => {
    setMode(nextMode);
    setError(null);
    setCode('');
    setCodeSent(false);
  };

  async function sendCode() {
    setError(null);
    if (!email.trim()) {
      setError('Enter your email address and we will send the code there.');
      return;
    }
    setBusy(true);
    try {
      await browserApi.post('/auth/magic-code', { email: email.trim() });
      setCodeSent(true);
      setCode('');
      setBusy(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The code could not be sent.');
      setBusy(false);
    }
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);

    if (mode === 'code' && !codeSent) {
      await sendCode();
      return;
    }

    if (mode === 'code') {
      if (code.length !== 6) {
        setError('Enter the six-digit code from the email.');
        return;
      }
      setBusy(true);
      try {
        const result = await browserApi.post<{ mfaRequired?: boolean }>(
          '/auth/verify-magic-code',
          { email: email.trim(), code },
        );
        if (result.mfaRequired) {
          router.push(`/login/mfa?next=${encodeURIComponent(next)}`);
          return;
        }
        router.replace(next);
        router.refresh();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'That code was not accepted.');
        setCode('');
        setBusy(false);
      }
      return;
    }

    if (!email.trim() || !password) {
      setError('Enter your email address and your password.');
      return;
    }

    setBusy(true);
    try {
      const result = await browserApi.post<{ mfaRequired?: boolean }>(
        '/auth/login',
        {
          email: email.trim(),
          password,
        },
      );

      if (result.mfaRequired) {
        router.push(`/login/mfa?next=${encodeURIComponent(next)}`);
        return;
      }

      router.replace(next);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That did not work.');
      setBusy(false);
    }
  }

  const submitLabel =
    mode === 'code'
      ? codeSent
        ? 'Verify & sign in'
        : 'Send sign-in code'
      : 'Sign in';

  const fieldClass =
    'w-full rounded-md border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs font-mono text-zinc-900 focus:outline-none focus:ring-2 focus:ring-orange-500/40 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100';
  const labelClass =
    'mb-1.5 block text-xs font-medium text-zinc-700 dark:text-zinc-300';

  return (
    <div className="space-y-6 rounded-xl border border-zinc-200 bg-white p-7 shadow-xs dark:border-zinc-800/80 dark:bg-zinc-900/50">
      <div>
        <h2 className="text-xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
          {mode === 'signup' ? 'Create operator account' : 'Sign in'}
        </h2>
        <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
          {mode === 'signup'
            ? 'Register a new account on this platform.'
            : 'To your platform.'}
        </p>
      </div>

      {/* The three ways in */}
      <div className="grid grid-cols-3 gap-1 rounded-lg border border-zinc-200 bg-zinc-100 p-1 dark:border-zinc-800 dark:bg-zinc-950">
        {(
          [
            { id: 'password', label: 'Password' },
            { id: 'code', label: 'Sign in with a code' },
            { id: 'signup', label: 'Create account' },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => switchMode(tab.id)}
            className={`truncate rounded-md px-2 py-1.5 text-xs font-medium transition-colors ${
              mode === tab.id
                ? 'bg-white text-zinc-900 shadow-xs dark:bg-zinc-800 dark:text-zinc-100'
                : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {error ? (
        <div className="rounded-md border border-rose-500/30 bg-rose-500/5 px-3.5 py-2.5 text-xs text-rose-600 dark:text-rose-400">
          {error}
        </div>
      ) : null}

      {mode === 'password' ? (
        <form onSubmit={submit} className="space-y-4">
          <div>
            <label className={labelClass} htmlFor="login-email">
              Email
            </label>
            <input
              id="login-email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              autoComplete="username"
              className={fieldClass}
            />
          </div>

          <div>
            <label className={labelClass} htmlFor="login-password">
              Password
            </label>
            <PasswordInput
              id="login-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              autoComplete="current-password"
              required
            />
          </div>

          <button
            type="submit"
            disabled={busy}
            className="w-full rounded-md bg-orange-500 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-orange-600 disabled:opacity-50"
          >
            {busy ? 'Signing in…' : 'Sign in'}
          </button>

          <div className="flex items-center justify-between pt-1 text-xs">
            <Link
              href="/forgot-password"
              className="text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100"
            >
              Forgotten your password?
            </Link>
            <button
              type="button"
              onClick={() => switchMode('signup')}
              className="text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100"
            >
              Create an account
            </button>
          </div>
        </form>
      ) : null}

      {mode === 'code' ? (
        <form onSubmit={submit} className="space-y-4">
          <div>
            <label className={labelClass} htmlFor="code-email">
              Email
            </label>
            <input
              id="code-email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              autoComplete="username"
              className={fieldClass}
            />
          </div>

          {codeSent ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <label
                  htmlFor="code-input"
                  className="font-medium text-zinc-700 dark:text-zinc-300"
                >
                  6-digit code
                </label>
                <span className="text-zinc-500 dark:text-zinc-400">
                  Check your inbox — it works for ten minutes.
                </span>
              </div>
              <CodeInput
                value={code}
                onChange={setCode}
                autoFocus
                disabled={busy}
                label="The sign-in code"
              />
            </div>
          ) : null}

          <button
            type="submit"
            disabled={busy}
            className="inline-flex w-full items-center justify-center gap-2 rounded-md bg-orange-500 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-orange-600 disabled:opacity-50"
          >
            {busy ? 'Working…' : submitLabel}
          </button>
        </form>
      ) : null}

      {mode === 'signup' ? <RegisterForm embedded /> : null}
    </div>
  );
}
