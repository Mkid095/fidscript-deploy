'use client';

import { useEffect, useState, useTransition } from 'react';
import { KeyRound, Plus, Trash2 } from 'lucide-react';

import { CopyButton } from '@/components/design/ui';

import {
  createEmailKeyAction,
  deleteEmailKeyAction,
} from '@/app/(project)/projects/[projectId]/email/actions';

import {
  CARD,
  DIVIDE,
  EMPTY,
  ERROR_BOX,
  INPUT,
  LABEL,
  MONO,
  OK_BOX,
  OK_TEXT,
  SUB,
  TITLE,
  WARN_BOX,
  BTN,
  BTN_GHOST,
  BTN_ICON,
  BTN_PRIMARY,
} from './email-design';

/**
 * The keys that send mail.
 *
 * A key is shown once, when it is made — the platform keeps only its hash,
 * so it cannot be shown again. The show-once panel stands under the form,
 * and the key is copied from there.
 *
 * Under the keys, the API reference: how a key is used, in Resend's own
 * field names, so an integration written against Resend points here by
 * swapping the base URL and the key. The notice below it is the platform's
 * standing rule: a fresh domain's first emails may reach the spam folder,
 * and the product's copy must tell the end user to check it.
 */

// The platform's one delivery note, word-for-word, every place it appears.
const SPAM_NOTICE =
  'Emails from a fresh domain may land in the spam folder at first. Tell ' +
  'your users to check spam and mark the message “Not spam” — that is what ' +
  'trains delivery to improve.';

export function EmailKeysSection({
  projectId,
  keys,
  defaultKey = null,
}: {
  projectId: string;
  keys: Array<{ id: string; name: string; createdAt: string }>;
  /**
   * The platform's own default key, decrypted and handed over by the server.
   * Unlike a made key (shown once, gone for good), this one is readable
   * back on demand — it is what the install/setup system plugs in.
   */
  defaultKey?: string | null;
}) {
  const [name, setName] = useState('');
  const [made, setMade] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  // The curl example's base URL is this deployment's own origin. Read after
  // mount — the server renders the block with no URL, and the client fills
  // it in, so there is no hydration text to mismatch.
  const [origin, setOrigin] = useState('');
  useEffect(() => setOrigin(window.location.origin), []);

  const create = () => {
    setError(null);
    setMade(null);
    startTransition(async () => {
      const result = await createEmailKeyAction(projectId, name.trim());
      if (result.error) setError(result.error);
      else {
        setMade(result.key ?? null);
        setName('');
      }
    });
  };

  const remove = (keyId: string) => {
    setError(null);
    startTransition(async () => {
      const result = await deleteEmailKeyAction(projectId, keyId);
      if (result.error) setError(result.error);
    });
  };

  return (
    <section className={CARD}>
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-zinc-200 dark:border-zinc-800/80 px-6 py-4">
        <div>
          <h2 className={TITLE}>Sending keys</h2>
          <p className={`mt-0.5 ${SUB}`}>
            A key sends mail on this project&apos;s behalf, from a script or an application.
          </p>
        </div>
        <span className="text-xs font-mono tabular-nums text-zinc-500 dark:text-zinc-400">
          {keys.length} key{keys.length === 1 ? '' : 's'}
        </span>
      </div>

      {defaultKey ? (
        <div className="border-b border-zinc-200 dark:border-zinc-800/80 px-6 py-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <KeyRound className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                <span className="truncate text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                  Platform default
                </span>
              </div>
              <p className={`mt-1 ${SUB}`}>
                Minted by the platform when this project linked its domain — the
                key an app (or the install system) sends with. It is readable
                back on demand, unlike a made key.
              </p>
            </div>
            <CopyButton value={defaultKey} label="Copy default key" />
          </div>
        </div>
      ) : null}

      {keys.length === 0 ? (
        <div className={EMPTY}>
          No key yet. A key sends mail on this project&apos;s behalf.
        </div>
      ) : (
        <div className={DIVIDE}>
          {keys.map((key) => (
            <div
              key={key.id}
              className="flex items-center justify-between gap-3 px-6 py-3 text-xs"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <KeyRound className="h-3.5 w-3.5 shrink-0 text-orange-500" />
                  <span className="truncate font-semibold text-zinc-900 dark:text-zinc-100">
                    {key.name}
                  </span>
                </div>
                <div className={`mt-0.5 ${SUB}`}>
                  made {new Date(key.createdAt).toLocaleDateString('en-US')}
                </div>
              </div>
              <button
                type="button"
                onClick={() => remove(key.id)}
                className={BTN_ICON}
                aria-label={`Remove key ${key.name}`}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="border-t border-zinc-200 dark:border-zinc-800/80 p-6">
        <div className="max-w-xl space-y-4">
          <div>
            <label className={LABEL} htmlFor="key-name">
              Name
            </label>
            <input
              id="key-name"
              type="text"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="What the key is for — 'the website', 'the nightly report'"
              className={INPUT}
            />
          </div>

          {error ? <div className={ERROR_BOX}>{error}</div> : null}

          <button
            type="button"
            onClick={create}
            disabled={!name.trim() || pending}
            className={`${BTN} ${BTN_PRIMARY} px-3 py-1.5`}
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{pending ? 'Making…' : 'Make a key'}</span>
          </button>
        </div>
      </div>

      {made !== null ? (
        <div className={`${OK_BOX} mx-6 mb-6`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className={`${OK_TEXT} text-xs`}>
              The key is shown once and cannot be recovered. Copy it now.
            </p>
            <div className="flex items-center gap-2">
              <CopyButton value={made} label="Copy key" />
              <button
                type="button"
                onClick={() => setMade(null)}
                className={`${BTN} ${BTN_GHOST} px-3 py-1`}
              >
                I have saved it
              </button>
            </div>
          </div>
          <p className={`mt-2 break-all ${MONO} text-xs text-zinc-900 dark:text-zinc-100`}>
            {made}
          </p>
        </div>
      ) : null}

      {/* The API reference: the key's one job, shown exactly as it is called. */}
      <div className="border-t border-zinc-200 dark:border-zinc-800/80 p-6">
        <h3 className={TITLE}>Send mail by API</h3>
        <p className={`mt-0.5 ${SUB}`}>
          A key reaches one endpoint — the mail goes out on this project&apos;s
          own domain, with whatever HTML or inline CSS you send.
        </p>
        {origin ? (
          <div className={`mt-3 max-w-2xl overflow-x-auto rounded-md bg-zinc-50 dark:bg-zinc-950 ${MONO} p-3 text-[11px] leading-relaxed text-zinc-800 dark:text-zinc-200`}>
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-medium uppercase tracking-wide text-zinc-400 dark:text-zinc-500">
              The call, Resend-shaped
            </span>
            <CopyButton value={curlExample(origin, projectId)} label="Copy request" />
          </div>
          <pre className="mt-2 whitespace-pre-wrap break-all text-zinc-800 dark:text-zinc-200">{curlExample(origin, projectId)}</pre>
          </div>
        ) : null}

        <div className={`${WARN_BOX} mt-4 max-w-2xl`}>
          <div className="font-semibold">Delivery notice</div>
          <p className="mt-1 text-xs font-normal">{SPAM_NOTICE}</p>
        </div>
      </div>
    </section>
  );
}

/**
 * The curl example, one line at a time. The base URL is the deployment's own
 * origin (read on the client), the key stands in for the one just made, and
 * the From is a verified sender identity on the project's domain.
 */
function curlExample(origin: string, projectId: string): string {
  return [
    `curl ${origin}/api/v1/projects/${projectId}/email/emails \\`,
    `  -H "Content-Type: application/json" \\`,
    `  -H "X-API-Key: ek_YOUR_SENDING_KEY" \\`,
    '  -d \'{"to": ["user@example.com"], "from": "support@yourdomain.com",',
    '    "subject": "Your reset link", "html": "<h1>Reset link</h1>"}\'',
  ].join('\n');
}
