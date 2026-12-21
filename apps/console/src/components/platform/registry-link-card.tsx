'use client';

import { useState, useTransition } from 'react';

import {
  registryLinkAction,
  registryUnlinkAction,
} from '@/app/(platform)/settings/actions';

/**
 * The registry account, as a card: the link that makes one login reach both
 * the platform and the npm registry, and — while it is linked — the
 * install line a person copies into their terminal.
 *
 * The linked token is shown once, when the link is made; after that the
 * card only offers to re-mint it, the way the terminal offers it.
 */
export function RegistryLinkCard({
  registryUrl,
}: {
  registryUrl: string | null;
}) {
  const [token, setToken] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const link = () => {
    setToken(null);
    startTransition(async () => {
      const result = await registryLinkAction();
      if (result.token) setToken(result.token);
    });
  };

  const unlink = () => {
    setToken(null);
    startTransition(async () => {
      await registryUnlinkAction();
    });
  };

  return (
    <section className="rounded-lg border border-zinc-200 bg-white p-6 dark:border-zinc-800/80 dark:bg-zinc-900/40">
      <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
        The registry account
      </h2>
      <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
        One login reaches both the platform and the npm registry. Linking
        mints the registry token, and the terminal gets it from the link.
      </p>

      {token ? (
        <div className="mt-4 rounded-md border border-emerald-200 bg-emerald-50 p-4 dark:border-emerald-900/60 dark:bg-emerald-950/30">
          <p className="text-xs font-medium text-emerald-800 dark:text-emerald-200">
            The registry token, shown once:
          </p>
          <code className="mt-2 block break-all rounded bg-white px-3 py-2 font-mono text-xs text-zinc-800 dark:bg-zinc-900 dark:text-zinc-200">
            {token}
          </code>
          {registryUrl ? (
            <p className="mt-3 font-mono text-[11px] leading-relaxed text-emerald-800/80 dark:text-emerald-200/70">
              npm config set &ldquo;//{new URL(registryUrl).host}/:_authToken&rdquo; <span className="text-emerald-600 dark:text-emerald-400">&lt;the token&gt;</span>
              <br />
              npm config set @fidscript-deploy:registry {registryUrl}
            </p>
          ) : null}
        </div>
      ) : null}

      <div className="mt-4 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={link}
          disabled={pending}
          className="rounded-md bg-zinc-900 px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-zinc-800 disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900"
        >
          Link the registry account
        </button>
        <button
          type="button"
          onClick={unlink}
          disabled={pending}
          className="rounded-md border border-zinc-300 px-3.5 py-2 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
        >
          Unlink
        </button>
      </div>
    </section>
  );
}
