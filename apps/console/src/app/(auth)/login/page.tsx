import { Suspense } from 'react';

import { LoginCard } from '@/components/auth/login-card';

export const metadata = { title: 'Sign in' };

/**
 * Signing in, in the new design: the editorial column says what this
 * machine runs, and the card is the way in. The left column makes no
 * claims the sign-in screen cannot back — the node summary the design
 * mocked is gone; the screen is read-only before the session exists.
 */
export default function LoginPage() {
  return (
    <div className="grid w-full max-w-5xl grid-cols-1 items-center gap-10 lg:grid-cols-12">
      {/* The editorial side */}
      <div className="space-y-6 lg:col-span-6">
        <div className="font-mono text-xs text-orange-500">
          fidscript.com
        </div>
        <h1 className="text-3xl font-semibold tracking-tight text-zinc-900 sm:text-4xl dark:text-zinc-100 [text-wrap:balance]">
          Your own application cloud — on your own hardware.
        </h1>
        <p className="max-w-md text-sm leading-relaxed text-zinc-600 dark:text-zinc-400">
          Sign in to manage deployments, custom TLS domains, Postgres
          databases, Stalwart mail aliases, and host telemetry across every
          project workspace.
        </p>

        <div className="space-y-3 rounded-lg border border-zinc-200 bg-white p-5 text-xs dark:border-zinc-800/80 dark:bg-zinc-900/40">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-zinc-900 dark:text-zinc-100">
              What this console runs
            </span>
          </div>
          <ul className="grid grid-cols-1 gap-2.5 pt-1 sm:grid-cols-2">
            {[
              'Deployments from Git',
              'Custom domains & TLS',
              'Mail domains & aliases',
              'Host telemetry & storage',
            ].map((item) => (
              <li
                key={item}
                className="rounded-md border border-zinc-200 bg-zinc-50/70 p-3 text-zinc-700 dark:border-zinc-800 dark:bg-zinc-950/60 dark:text-zinc-300"
              >
                {item}
              </li>
            ))}
          </ul>
        </div>
      </div>

      {/* The way in */}
      <div className="lg:col-span-6">
        <Suspense
          fallback={
            <p className="text-sm text-zinc-500 dark:text-zinc-400">
              Loading…
            </p>
          }
        >
          <LoginCard />
        </Suspense>
      </div>
    </div>
  );
}
