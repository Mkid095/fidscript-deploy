'use client';

import { useState, useTransition } from 'react';
import { Check, Eye, Plus, ShieldCheck, Unplug } from 'lucide-react';

import { CopyButton } from '@/components/design/ui';
import type {
  ProjectRegistryConnectionView,
  RegistryUpdatePolicy,
} from '@/lib/api/project-registry';

import {
  connectProjectRegistryAction,
  disconnectProjectRegistryAction,
  setProjectRegistrySettingsAction,
  verifyProjectRegistryConnectionAction,
} from '@/app/(project)/projects/[projectId]/packages/actions';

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
  SELECT,
  SUB,
  TITLE,
  BTN,
  BTN_GHOST,
  BTN_PRIMARY,
} from './email-design';

const STATE_LABEL: Record<
  string,
  { label: string; tone: string }
> = {
  NOT_CONNECTED: { label: 'Not connected', tone: 'text-zinc-500 dark:text-zinc-400' },
  VERIFYING: { label: 'Verifying', tone: 'text-zinc-500 dark:text-zinc-400' },
  VERIFIED: { label: 'Verified', tone: 'text-emerald-600 dark:text-emerald-400' },
  UNREACHABLE: { label: 'Registry unreachable', tone: 'text-amber-600 dark:text-amber-400' },
  CATALOG_SYNCED: { label: 'Catalogue synchronized', tone: 'text-emerald-600 dark:text-emerald-400' },
  DEGRADED: { label: 'Degraded — check the credential', tone: 'text-amber-600 dark:text-amber-400' },
  DISCONNECTED: { label: 'Disconnected', tone: 'text-zinc-500 dark:text-zinc-400' },
};

/**
 * The registry accounts, connected to this project.
 *
 * Two ways in: generate an account the platform manages (it holds the
 * password, encrypts it, mints the token) or connect the owner's existing
 * one — which is checked against the registry, and only an accepted
 * sign-in counts. The states are separate on purpose: "credentials
 * submitted" is not "verified".
 */
export function RegistryAccountsSection({
  projectId,
  connections,
  revocation,
  defaultOpen,
}: {
  projectId: string;
  connections: ProjectRegistryConnectionView[];
  revocation: 'supported' | 'user-side-only';
  defaultOpen?: boolean;
}) {
  const [dialog, setDialog] = useState<'generate' | 'connect' | null>(
    defaultOpen ? 'generate' : null,
  );
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{
    token?: string;
    note?: string;
    message?: string;
  } | null>(null);
  const [pending, startTransition] = useTransition();

  const connect = (mode: 'generate' | 'connect') => {
    setError(null);
    setResult(null);
    startTransition(async () => {
      const response = await connectProjectRegistryAction(
        projectId,
        mode,
        email.trim(),
        mode === 'connect' ? password : undefined,
        username.trim() || undefined,
      );
      if (response.error) {
        setError(response.error);
      } else {
        setDialog(null);
        setPassword('');
        setUsername('');
        setEmail('');
        setResult({
          token: response.registryToken,
          note:
            response.tokenNote ??
            'Store it as FIDSCRIPT_REGISTRY_TOKEN. The generated configuration references the variable, never the value.',
        });
      }
    });
  };

  const active = connections.filter((c) => c.state !== 'DISCONNECTED');
  const inactive = connections.filter((c) => c.state === 'DISCONNECTED');

  return (
    <section className={CARD}>
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-zinc-200 dark:border-zinc-800/80 px-6 py-4">
        <div>
          <h2 className={TITLE}>Connected accounts</h2>
          <p className={`mt-0.5 ${SUB}`}>
            A connected account is not a dependency: it lists what is
            available. The packages this project uses are chosen below.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setError(null);
            setResult(null);
            setDialog(dialog ? null : 'generate');
          }}
          className={`${BTN} ${BTN_PRIMARY}`}
        >
          <Plus className="h-3.5 w-3.5" />
          <span>Connect an account</span>
        </button>
      </div>

      {dialog ? (
        <div className="border-b border-zinc-200 dark:border-zinc-800/80 p-6 space-y-4">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 max-w-md">
            {(
              [
                { id: 'generate', title: 'Generate for this project', body: 'The platform creates the registry account and holds its password. You get the token once.' },
                { id: 'connect', title: 'Connect an existing one', body: 'Your registry username and password, checked against the registry. Only an accepted sign-in counts.' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setDialog(tab.id)}
                className={`rounded-md border p-3 text-left transition-colors ${
                  dialog === tab.id
                    ? 'border-orange-500/60 bg-orange-500/5'
                    : 'border-zinc-200 dark:border-zinc-800 hover:bg-zinc-50 dark:hover:bg-zinc-800/60'
                }`}
              >
                <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                  {tab.title}
                </div>
                <div className="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400">
                  {tab.body}
                </div>
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
            <div>
              <label className={LABEL} htmlFor="registry-username">
                Registry username
              </label>
              <input
                id="registry-username"
                type="text"
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                placeholder="the account the registry signs in as"
                className={`${INPUT} ${MONO}`}
                autoComplete="off"
              />
              <p className={`mt-1 ${SUB}`}>
                {dialog === 'generate'
                  ? 'Leave it empty and the platform maps the email below to a username (@ read as a dot).'
                  : 'The registry signs this username in with the password below.'}
              </p>
            </div>
            <div>
              <label className={LABEL} htmlFor="registry-email">
                Notice email <span className={`font-normal ${SUB}`}>· optional</span>
              </label>
              <input
                id="registry-email"
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="where update notices are sent"
                className={`${INPUT} ${MONO}`}
              />
              <p className={`mt-1 ${SUB}`}>
                Not a credential: update notices go here, or to the connection&rsquo;s own recipient.
              </p>
            </div>
            {dialog === 'connect' ? (
              <div>
                <label className={LABEL} htmlFor="registry-password">
                  Account password
                </label>
                <input
                  id="registry-password"
                  type="password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="the registry's password for this account"
                  className={`${INPUT} ${MONO}`}
                  autoComplete="current-password"
                />
                <p className={`mt-1 ${SUB}`}>
                  Checked against the registry, never logged, stored encrypted.
                </p>
              </div>
            ) : null}
          </div>

          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => connect(dialog)}
              disabled={
                pending ||
                (!username.trim() && !email.trim()) ||
                (dialog === 'connect' && !password)
              }
              className={`${BTN} ${BTN_PRIMARY}`}
            >
              {dialog === 'generate' ? (
                <ShieldCheck className="h-3.5 w-3.5" />
              ) : (
                <Check className="h-3.5 w-3.5" />
              )}
              <span>
                {dialog === 'generate' ? 'Generate the account' : 'Verify and connect'}
              </span>
            </button>
            {pending ? (
              <span className={`text-xs ${SUB}`}>Talking to the registry…</span>
            ) : null}
          </div>

          {error ? <div className={ERROR_BOX}>{error}</div> : null}
        </div>
      ) : null}

      {result ? (
        <div className={`${OK_BOX} border-b border-emerald-500/20 p-6 space-y-2`}>
          <div className={`${OK_TEXT} text-xs`}>
            Account connected. Its token, shown once:
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <code className="rounded bg-zinc-950 px-2 py-1 text-xs font-mono text-emerald-300 break-all max-w-full">
              {result.token}
            </code>
            <CopyButton value={result.token ?? ''} label="Copy token" />
          </div>
          <p className={`text-[11px] ${SUB}`}>{result.note}</p>
        </div>
      ) : null}

      {active.length === 0 && inactive.length === 0 ? (
        <div className={EMPTY}>
          No registry account is connected to this project yet. Connect one
          above — generate it, or bring your own.
        </div>
      ) : (
        <div className={DIVIDE}>
          {[...active, ...inactive].map((connection) => (
            <ConnectionRow
              key={connection.id}
              projectId={projectId}
              connection={connection}
              revocation={revocation}
            />
          ))}
        </div>
      )}
    </section>
  );
}

function ConnectionRow({
  projectId,
  connection,
  revocation,
}: {
  projectId: string;
  connection: ProjectRegistryConnectionView;
  revocation: 'supported' | 'user-side-only';
}) {
  const [checking, setChecking] = useState<string | null>(null);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [policy, setPolicy] = useState<RegistryUpdatePolicy>(
    connection.updatePolicy,
  );
  const [notifyEmail, setNotifyEmail] = useState(
    connection.notifyEmail ?? '',
  );
  const [pending, startTransition] = useTransition();

  const state = STATE_LABEL[connection.state] ?? STATE_LABEL.NOT_CONNECTED;

  const verify = () => {
    setChecking('running');
    startTransition(async () => {
      const response =
        await verifyProjectRegistryConnectionAction(
          projectId,
          connection.id,
        );
      setChecking(null);
      setConfirmDisconnect(false);
      if (response.error) {
        setChecking(`failed: ${response.error}`);
      } else if (response.verified === false) {
        setChecking(`failed: ${response.reason ?? 'the registry did not accept the credential'}`);
      }
      // A successful check revalidates the page, which is where the new
      // "last verified" comes from.
    });
  };

  const disconnect = () => {
    setConfirmDisconnect(false);
    startTransition(async () => {
      await disconnectProjectRegistryAction(projectId, connection.id);
    });
  };

  const saveSettings = () => {
    startTransition(async () => {
      await setProjectRegistrySettingsAction(projectId, connection.id, {
        updatePolicy: policy,
        notifyEmail: notifyEmail,
      });
    });
  };

  return (
    <div className="px-6 py-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5">
            <span className={`text-sm font-semibold ${MONO} text-zinc-900 dark:text-zinc-100`}>
              {connection.account.name}
            </span>
            <span className="rounded-full border border-zinc-200 dark:border-zinc-700 px-2 py-0.5 text-[10px] font-medium text-zinc-500 dark:text-zinc-400">
              {connection.account.source === 'GENERATED'
                ? 'made by the platform'
                : 'owner-connected'}
            </span>
          </div>
          <div className={`mt-1 ${MONO} ${SUB}`}>
            {connection.account.email
              ? connection.account.email
              : 'No notice email recorded — notices use the connection’s recipient.'}
          </div>
        </div>
        <div className="flex items-center gap-3">
          <span className={`text-xs font-medium ${state.tone}`}>
            {state.label}
            {connection.lastVerifiedAt ? (
              <span className={`ml-2 ${SUB}`}>
                verified {new Date(connection.lastVerifiedAt).toLocaleDateString('en-US')}
              </span>
            ) : null}
          </span>
          <button
            type="button"
            onClick={verify}
            disabled={connection.state === 'DISCONNECTED' || pending}
            className={`${BTN} ${BTN_GHOST} px-3 py-1.5`}
          >
            <Check className="h-3.5 w-3.5 text-orange-500" />
            <span>Verify</span>
          </button>
          {confirmDisconnect ? (
            <button
              type="button"
              onClick={disconnect}
              className={`${BTN} ${BTN_PRIMARY} px-3 py-1.5 bg-rose-500 hover:bg-rose-600`}
            >
              <span>Disconnect</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmDisconnect(true)}
              disabled={connection.state === 'DISCONNECTED' || pending}
              className={`${BTN} ${BTN_GHOST} px-3 py-1.5`}
            >
              <Unplug className="h-3.5 w-3.5" />
              <span>Disconnect</span>
            </button>
          )}
        </div>
      </div>

      {checking ? (
        <div className={`${ERROR_BOX} border-amber-500/30 bg-amber-500/5 text-amber-700 dark:text-amber-400`}>
          {checking === 'running' ? 'Asking the registry…' : checking}
        </div>
      ) : null}

      {connection.state !== 'DISCONNECTED' ? (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
          <div>
            <label className={LABEL}>
              When a chosen package updates
            </label>
            <select
              value={policy}
              onChange={(event) => setPolicy(event.target.value as RegistryUpdatePolicy)}
              className={SELECT}
            >
              <option value="MANUAL">Manual — detect, I decide</option>
              <option value="NOTIFY">Notify — email me, I approve</option>
              <option value="AUTO_COMPAT">Auto compatible — apply patch/minor</option>
            </select>
          </div>
          <div>
            <label className={LABEL}>Notice recipient</label>
            <input
              type="email"
              value={notifyEmail}
              onChange={(event) => setNotifyEmail(event.target.value)}
              placeholder="the account's own address"
              className={`${INPUT} ${MONO}`}
            />
          </div>
          <div className="flex items-end">
            <button
              type="button"
              onClick={saveSettings}
              disabled={pending}
              className={`${BTN} ${BTN_GHOST} w-full`}
            >
              <Eye className="h-3.5 w-3.5" />
              <span>Save settings</span>
            </button>
          </div>
        </div>
      ) : null}

      {connection.state === 'DISCONNECTED' && connection.account.source === 'GENERATED' ? (
        <p className={`text-[11px] ${SUB}`}>
          {revocation === 'supported'
            ? 'Disconnected: the platform removed the registry account; its tokens no longer work. The packages stay published.'
            : 'Disconnected from this project. This registry has no revocation the platform can drive: the account may still exist in the registry.'}
        </p>
      ) : null}
    </div>
  );
}
