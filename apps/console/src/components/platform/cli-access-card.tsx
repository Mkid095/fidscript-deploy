'use client';

import { useState } from 'react';

import type { RegistryStatus } from '@/lib/api/platform';
import type { User } from '@/lib/api/types';
import { Badge } from '@/components/ui/feedback';
import { PackageVersionBadge } from '@/components/platform/package-version-badge';

const CLI_PACKAGE = '@fidscript-deploy/cli';
/** Where the current build is published — public npm lags behind it. */
const REGISTRY_URL = 'https://registry.fidscript.com';


/**
 * The settings the fidscript CLI needs, in one place.
 *
 * A person lands here signed in, reads the details (the API address, the
 * registry, the npm routing) and mints an access token below this card.
 * Every value is the platform's own — the API address is the one this
 * dashboard answers on, and the registry address is what the platform
 * reports, so nothing here is a guess.
 */
export function CliAccessCard({
  user,
  apiUrl,
  registry,
  cliVersion,
}: {
  user: User | null;
  apiUrl: string;
  registry: RegistryStatus;
  /** The registry's current `latest` for the CLI, or null when it is unknown. */
  cliVersion?: string | null;
}) {
  return (
    <div className="space-y-4">
      {user ? (
        <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
          <span>Signed in as</span>
          <span className="font-mono text-zinc-900 dark:text-zinc-100">{user.email}</span>
          <Badge tone="neutral">{user.role.toLowerCase()}</Badge>
        </div>
      ) : null}

      <dl className="grid gap-3 text-sm sm:grid-cols-2">
        <Detail label="API address" hint="What the CLI talks to — this dashboard's own address.">
          <CopyValue value={apiUrl} />
        </Detail>
        <Detail
          label="Registry"
          hint={
            registry.linked
              ? `Linked as ${registry.registryUser ?? 'your account'} — the registry's name for this login (the email, with @ read as a dot).`
              : 'Not linked yet — link it in the registry card below.'
          }
        >
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-xs text-zinc-700 dark:text-zinc-300">
              {registry.registryUrl ?? 'the platform registry'}
            </span>
            <Badge tone={registry.linked ? 'success' : 'neutral'}>
              {registry.linked ? 'linked' : 'not linked'}
            </Badge>
          </span>
        </Detail>
        <Detail
          label="npm routing"
          hint="What fidscript login points npm at, so plain installs resolve from the registry, not the public npm."
        >
          <span className="font-mono text-xs text-zinc-700 dark:text-zinc-300">
            @fidscript-deploy, @fidscript → {registry.registryUrl ?? 'the registry'}
          </span>
        </Detail>
        <Detail
          label="Access token"
          hint="Minted in the card below this one — a key acts as you, with the scopes you choose."
        >
          <span className="font-mono text-xs text-zinc-700 dark:text-zinc-300">
            fsk_… — one login, every capability
          </span>
        </Detail>
      </dl>

      <div className="rounded-md border border-zinc-200 bg-zinc-50 p-4 dark:border-zinc-800 dark:bg-zinc-950/40">
        <p className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">Use the CLI</p>
        <ol className="mt-2 space-y-2 text-xs text-zinc-600 dark:text-zinc-400">
          <li className="flex flex-wrap items-center gap-2">
            <span className="text-zinc-400 dark:text-zinc-500">1</span>
            <span>Install it, from the platform registry — the current build lives there; the copy on public npm is older and will not point at this platform</span>
            <CopyCode value={`npm i -g ${CLI_PACKAGE} --registry ${REGISTRY_URL}`} />
            <PackageVersionBadge name={CLI_PACKAGE} version={cliVersion ?? null} />
          </li>
          <li className="flex flex-wrap items-center gap-2">
            <span className="text-zinc-400 dark:text-zinc-500">2</span>
            <span>Point it at this platform, and make a project the current one</span>
            <CopyCode value={`fidscript configure`} />
          </li>
          <li className="flex flex-wrap items-center gap-2">
            <span className="text-zinc-400 dark:text-zinc-500">3</span>
            <span>Sign in — pick the way in: add a key (paste one minted below), or the website login (sign in in the browser, choose the permission, and the key lands in the terminal). Or store a key straight away:</span>
            <CopyCode value="fidscript login" />
            <CopyCode value={'fidscript login <fsk_…>'} />
          </li>
          <li className="flex flex-wrap items-center gap-2">
            <span className="text-zinc-400 dark:text-zinc-500">4</span>
            <span>Keep it current — checks the platform registry for a newer build and upgrades in place</span>
            <CopyCode value="fidscript update" />
            <CopyCode value="fidscript update --check" />
          </li>
        </ol>
      </div>
    </div>
  );
}

function Detail({
  label,
  hint,
  children,
}: {
  label: string;
  hint: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <dt className="text-xs font-medium text-zinc-500 dark:text-zinc-400">{label}</dt>
      <dd className="mt-1 text-sm text-zinc-900 dark:text-zinc-100">{children}</dd>
      <p className="mt-1 text-[11px] leading-snug text-zinc-400 dark:text-zinc-500">{hint}</p>
    </div>
  );
}

/** The value and a copy affordance — the details are meant to be carried away. */
function CopyValue({ value }: { value: string }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <span className="break-all font-mono text-xs text-zinc-700 dark:text-zinc-300">{value}</span>
      <CopyButton text={value} />
    </span>
  );
}

function CopyCode({ value }: { value: string }) {
  // JSX already escapes what it renders: show the value as-is, and only
  // the copy affordance carries the raw string.
  return (
    <span className="inline-flex items-center gap-1.5">
      <code className="rounded bg-zinc-200/70 px-1.5 py-0.5 font-mono text-[11px] text-zinc-800 dark:bg-zinc-800 dark:text-zinc-200">
        {value}
      </code>
      <CopyButton text={value} />
    </span>
  );
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // The clipboard can be unavailable (http, no permission) — the value
      // stays readable, so nothing is lost.
    }
  };
  return (
    <button
      type="button"
      onClick={copy}
      className="text-[11px] text-zinc-400 transition hover:text-zinc-700 dark:hover:text-zinc-200"
      aria-label={`Copy ${text}`}
    >
      {copied ? 'copied ✓' : 'copy'}
    </button>
  );
}
