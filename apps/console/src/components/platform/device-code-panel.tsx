'use client';

import { useState, useTransition } from 'react';

import { Button } from '@/components/ui/button';
import { Badge, ErrorState } from '@/components/ui/feedback';
import type { DeviceCodeStatus } from '@/lib/api/platform';
import { approveDeviceLinkAction, denyDeviceLinkAction } from '@/app/(platform)/settings/actions';

/** The scopes grouped the way a person thinks about them: resource first. */
function groupScopes(scopes: string[]): Array<{ resource: string; labels: string[] }> {
  const groups = new Map<string, string[]>();
  for (const scope of scopes) {
    const [resource, ...rest] = scope.split(':');
    groups.set(resource, [...(groups.get(resource) ?? []), rest.join(':')]);
  }
  return Array.from(groups, ([resource, labels]) => ({ resource, labels }));
}

/** The device the CLI told the platform about, in its own words. */
function deviceLines(info: Record<string, unknown>): Array<{ label: string; value: string }> {
  const lines: Array<{ label: string; value: string }> = [];
  const put = (label: string, value: unknown) => {
    if (value !== undefined && value !== null && value !== '') {
      lines.push({ label, value: String(value) });
    }
  };
  put('Computer', info.hostname ?? info.computer);
  put('Operating system', info.os);
  put('Architecture', info.arch);
  put('Application', info.application ?? 'FIDScript CLI');
  put('CLI version', info.cliVersion ?? info.version);
  put('From', info.ip);
  return lines;
}

/**
 * The code screen's approval: confirm the device, choose the permission,
 * allow it or deny it.
 *
 * The device is shown back — the machine that asked, in its own words, and
 * from where the platform saw it. The account is the one who signed in
 * here (the terminal named no one: no email, no API URL). The permission
 * is the decision: all of it, or a specific set of scopes — and the
 * default is the small one, because the screen exists to grant, not to
 * assume.
 */
export function DeviceCodePanel({
  link,
  code,
  workspaces,
  scopes,
}: {
  link: DeviceCodeStatus;
  code: string;
  workspaces: Array<{ name: string; slug: string }>;
  scopes: string[];
}) {
  const [pending, startTransition] = useTransition();
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Least privilege is the default: the decision is made on this screen,
  // and the screen does not make it for the person.
  const [all, setAll] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const done = link.status === 'APPROVED' || link.status === 'REDEEMED' || link.status === 'DENIED';
  const device = deviceLines(link.deviceInfo ?? {});

  const toggleScope = (scope: string) => {
    const next = new Set(selected);
    if (next.has(scope)) next.delete(scope);
    else next.add(scope);
    setSelected(next);
  };

  const act = (kind: 'approve' | 'deny') => {
    setError(null);
    setNote(null);
    startTransition(async () => {
      const target = { code };
      if (kind === 'approve') {
        const result = await approveDeviceLinkAction(target, {
          ...(all || selected.size === 0 ? {} : { scopes: Array.from(selected) }),
        });
        if (result.error) setError(result.error);
        else if (result.ok) setNote('Approved — the terminal is being handed its key.');
      } else {
        const result = await denyDeviceLinkAction(target);
        if (result.error) setError(result.error);
        else if (result.ok) setNote('Denied — the terminal has been told.');
      }
    });
  };

  if (link.status === 'EXPIRED') {
    return (
      <ErrorState
        title="The code has expired"
        message="Ten minutes is the whole of its authority. Run fidscript login again on the terminal and enter the new code."
      />
    );
  }

  if (link.status === 'DENIED') {
    return (
      <div className="rounded-md border border-zinc-500/30 bg-zinc-500/5 p-4">
        <p className="text-sm font-medium text-zinc-700 dark:text-zinc-300">
          Denied. The terminal has been told — it will say the request was
          cancelled, and it can try again with a fresh code.
        </p>
      </div>
    );
  }

  if (done) {
    return (
      <div className="rounded-md border border-emerald-500/30 bg-emerald-500/5 p-4">
        <p className="text-sm font-medium text-emerald-700 dark:text-emerald-400">
          {link.status === 'REDEEMED'
            ? 'Delivered. The terminal has its key — nothing more to do here.'
            : 'Approved. The terminal is being handed its key as it checks in.'}
        </p>
        <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
          The key is revocable, like every key: it can be taken back from
          the keys list at any time.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Step: confirm this is your device — the machine in its own words. */}
      <div>
        <p className="text-xs font-semibold tracking-wide text-zinc-500 uppercase dark:text-zinc-400">
          Confirm this is your device
        </p>
        <div className="mt-2 rounded-md border border-zinc-200 p-3 dark:border-zinc-800">
          {device.length > 0 ? (
            <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs">
              {device.map((line) => (
                <div key={line.label} className="contents">
                  <dt className="text-zinc-500 dark:text-zinc-400">{line.label}</dt>
                  <dd className="truncate font-mono text-zinc-900 dark:text-zinc-100">
                    {line.value}
                  </dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              A terminal asked to connect, but did not say who it is.
            </p>
          )}
        </div>
        <p className="mt-1.5 text-xs text-zinc-500 dark:text-zinc-400">
          This is a device asking for a key, not someone signing in as you.
          If you did not run <code>fidscript login</code> on this machine,
          deny it.
        </p>
      </div>

      {/* Step: grant access to — the workspaces the account reaches. The
          choice here is explicit; what the key can do is decided below. */}
      <div>
        <p className="text-xs font-semibold tracking-wide text-zinc-500 uppercase dark:text-zinc-400">
          Grant access to
        </p>
        {workspaces.length > 0 ? (
          <ul className="mt-2 space-y-1.5">
            {workspaces.map((workspace) => (
              <li
                key={workspace.slug}
                className="flex items-center gap-2 rounded-md border border-zinc-200 px-3 py-2 text-xs dark:border-zinc-800"
              >
                <span className="font-medium text-zinc-900 dark:text-zinc-100">
                  {workspace.name}
                </span>
                <Badge tone="neutral">{workspace.slug}</Badge>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 rounded-md border border-zinc-200 px-3 py-2 text-xs text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
            Your account — the key reaches what the scopes below allow,
            across every workspace you belong to.
          </p>
        )}
      </div>

      {/* Step: the permission — all of it, or the specific scopes. The
          default is the specific, nothing checked: grant, do not assume. */}
      <div>
        <p className="text-xs font-semibold tracking-wide text-zinc-500 uppercase dark:text-zinc-400">
          Permissions
        </p>
        <div className="mt-2 flex items-center gap-4 text-xs">
          <label className="flex cursor-pointer items-center gap-2 font-medium text-zinc-900 dark:text-zinc-100">
            <input
              type="radio"
              name="device-code-permission"
              checked={all}
              onChange={() => setAll(true)}
              className="accent-[var(--color-accent)]"
            />
            All permissions
          </label>
          <label className="flex cursor-pointer items-center gap-2 font-medium text-zinc-500 dark:text-zinc-400">
            <input
              type="radio"
              name="device-code-permission"
              checked={!all}
              onChange={() => setAll(false)}
              className="accent-[var(--color-accent)]"
            />
            Specific scopes
          </label>
        </div>

        {!all ? (
          <div className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {groupScopes(scopes).map((group) => (
              <div
                key={group.resource}
                className="rounded-md border border-zinc-200 p-2.5 dark:border-zinc-800"
              >
                <p className="mb-1.5 font-mono text-[11px] font-semibold tracking-wider text-zinc-500 uppercase dark:text-zinc-400">
                  {group.resource}
                </p>
                <div className="space-y-1">
                  {group.labels.map((label) => {
                    const value = `${group.resource}:${label}`;
                    const checked = selected.has(value);
                    return (
                      <label
                        key={value}
                        className="flex cursor-pointer items-center gap-2 text-xs text-zinc-700 dark:text-zinc-300"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleScope(value)}
                          className="accent-[var(--color-accent)]"
                        />
                        {value}
                      </label>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
            The key reaches everything the account reaches. Check
            specific scopes when the terminal only needs a part of it.
          </p>
        )}
      </div>

      {note ? (
        <p className="text-xs font-medium text-emerald-600 dark:text-emerald-400">{note}</p>
      ) : null}
      {error ? (
        <div className="rounded-md border border-rose-500/30 bg-rose-500/5 p-3">
          <ErrorState message={error} />
        </div>
      ) : null}

      {link.status === 'PENDING' ? (
        <div className="flex items-center gap-3">
          <Button variant="primary" onClick={() => act('approve')} loading={pending}>
            Allow access
          </Button>
          <Button variant="secondary" onClick={() => act('deny')} loading={pending}>
            Cancel
          </Button>
        </div>
      ) : null}
    </div>
  );
}
