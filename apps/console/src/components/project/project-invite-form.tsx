'use client';

import { useState, useTransition } from 'react';

import { CopyButton } from '@/components/design/ui';
import { inviteMemberAction } from '@/app/(project)/projects/[projectId]/members/actions';

/**
 * Inviting somebody into the project.
 *
 * The platform does not send the mail — it makes the invitation and hands
 * back the link, so the link is shown here to be sent on. Only a link the
 * action actually returned is ever shown; there is nothing to guess.
 */
export function ProjectInviteForm({ projectId }: { projectId: string }) {
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('developer');
  const [error, setError] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const invite = () => {
    setError(null);
    setLink(null);
    startTransition(async () => {
      const result = await inviteMemberAction(projectId, { email, role });
      if (result.error) {
        setError(result.error);
        return;
      }
      if (result.token) {
        setLink(
          `${window.location.origin}/invitations/accept?token=${result.token}`,
        );
        setEmail('');
      }
    });
  };

  const inputClass =
    'w-full px-3 py-2 text-xs rounded-md border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-orange-500/40';

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="sm:col-span-2">
          <label
            htmlFor="invite-email"
            className="mb-1.5 block text-xs font-medium text-zinc-700 dark:text-zinc-300"
          >
            Email
          </label>
          <input
            id="invite-email"
            type="email"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="colleague@example.com"
            className={inputClass}
          />
        </div>

        <div>
          <label
            htmlFor="invite-role"
            className="mb-1.5 block text-xs font-medium text-zinc-700 dark:text-zinc-300"
          >
            Role
          </label>
          <select
            id="invite-role"
            value={role}
            onChange={(event) => setRole(event.target.value)}
            className={inputClass}
          >
            <option value="admin">Admin</option>
            <option value="developer">Developer</option>
            <option value="viewer">Viewer</option>
          </select>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-4">
        <button
          type="button"
          disabled={!email.trim() || pending}
          onClick={invite}
          className="rounded-md bg-orange-500 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-orange-600 disabled:opacity-40"
        >
          {pending ? 'Inviting…' : 'Invite'}
        </button>

        {link ? (
          <div className="flex items-center gap-2 text-xs">
            <code className="max-w-xs truncate rounded bg-zinc-100 px-2.5 py-1 font-mono text-zinc-700 dark:bg-zinc-900 dark:text-zinc-300">
              {link}
            </code>
            <CopyButton value={link} label="Copy link" />
          </div>
        ) : null}
      </div>

      {error ? (
        <p className="text-xs text-rose-600 dark:text-rose-400">{error}</p>
      ) : null}
      {link ? (
        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          The invitation is ready. It is valid for seven days — the platform
          does not send mail, so send it yourself.
        </p>
      ) : null}
    </div>
  );
}
