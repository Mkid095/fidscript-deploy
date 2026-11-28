import type { ReactNode } from 'react';

/**
 * The card the smaller auth screens sit in.
 *
 * The login screen has its own split layout; everything else — the
 * challenge, the recovery, the confirmation — is one card, centred, with
 * the line about what this machine is.
 */
export function AuthCard({
  title,
  children,
}: {
  title?: string;
  children: ReactNode;
}) {
  return (
    <div className="w-full max-w-[420px]">
      <div className="panel-enter rounded-xl border border-zinc-200 bg-white p-6 shadow-xs dark:border-zinc-800 dark:bg-zinc-900/50 sm:p-8">
        {title ? (
          <h1 className="text-xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
            {title}
          </h1>
        ) : null}
        <div className={title ? 'mt-4' : undefined}>{children}</div>
      </div>
      <p className="mt-6 text-center text-xs text-zinc-500 dark:text-zinc-400">
        Your own application cloud — the data, the mail, the messages and
        the packages, on your own hardware.
      </p>
    </div>
  );
}
