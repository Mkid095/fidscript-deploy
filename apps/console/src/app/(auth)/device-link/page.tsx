import Link from 'next/link';

import { sessionUser, deviceLinkStatus, deviceCodeStatus, scopeCatalogue } from '@/lib/api/platform';
import { listProjects } from '@/lib/api/projects';
import { ErrorState } from '@/components/ui/feedback';
import { Button } from '@/components/ui/button';
import { AuthCard } from '@/components/auth/auth-card';
import { DeviceLinkPanel } from '@/components/platform/device-link-panel';
import { DeviceCodePanel } from '@/components/platform/device-code-panel';

export const metadata = { title: 'Connect a device' };

/**
 * The device screen — a terminal that ran `fidscript login` is waiting.
 *
 * Two faces, one address. The code face (`?code=`) is the terminal's: it
 * named nothing when it opened — no API URL, no email — so the check is
 * the device shown back and the permission chosen here, and the account
 * is the one who signs in. The link face (`?key=`) is the dashboard's:
 * the link names the account its machine belongs to, and the approval is
 * refused when the signed-in person is not that account.
 *
 * Either way the minted key is an ordinary revocable one, delivered to the
 * waiting terminal exactly once.
 */
export default async function DeviceLinkPage({
  searchParams,
}: {
  searchParams: Promise<{ key?: string; code?: string }>;
}) {
  const { key, code } = await searchParams;

  if (!key && !code) {
    return (
      <AuthCard title="No device at this address">
        <ErrorState
          title="No device request here"
          message="Open the code fidscript login printed in the terminal — the code is the whole of what this screen is for."
        />
      </AuthCard>
    );
  }

  const user = await sessionUser();
  const next = `/device-link${key ? `?key=${encodeURIComponent(key)}` : ''}${code ? `${key ? '&' : '?'}code=${encodeURIComponent(code)}` : ''}`;

  if (!user) {
    return (
      <AuthCard title="Connect the device">
        <p className="text-sm text-zinc-600 dark:text-zinc-400">
          A terminal is waiting for a key. Sign in to see what it is and
          choose what it may reach.
        </p>
        <div className="mt-4 flex items-center gap-3">
          <Link href={`/login?next=${encodeURIComponent(next)}`}>
            <Button variant="primary" size="sm">Sign in to continue</Button>
          </Link>
        </div>
      </AuthCard>
    );
  }

  // The code face: the device in its own words, and the workspaces the
  // grant would span.
  if (code) {
    const [link, scopes, projects] = await Promise.all([
      deviceCodeStatus(code).catch(() => null),
      scopeCatalogue().catch(() => [] as string[]),
      listProjects().catch(() => [] as Array<{ name: string; slug: string }>),
    ]);

    return (
      <AuthCard title="Connect the device">
        <p className="text-sm text-zinc-600 dark:text-zinc-400">
          A terminal is asking for a key. Confirm it is yours, choose what
          it may reach, and allow it — or deny it and the terminal is told.
        </p>
        {!link ? (
          <div className="mt-4">
            <ErrorState
              title="No device at that code"
              message="It may have been used already, or it has expired — ten minutes is the whole of its authority. Run fidscript login again on the terminal and enter the new code."
            />
          </div>
        ) : (
          <div className="mt-4">
            <DeviceCodePanel
              link={link}
              code={code}
              workspaces={projects.map((project) => ({
                name: project.name,
                slug: project.slug,
              }))}
              scopes={scopes}
            />
          </div>
        )}
      </AuthCard>
    );
  }

  // The link face: the dashboard opened a link for a named machine.
  const [link, scopes] = await Promise.all([
    deviceLinkStatus(key!).catch(() => null),
    scopeCatalogue().catch(() => [] as string[]),
  ]);

  return (
    <AuthCard title="Connect the terminal">
      <p className="text-sm text-zinc-600 dark:text-zinc-400">
        A terminal is waiting for a key. Sign in as the account it named,
        choose what it may reach, and it receives the key at once.
      </p>

      {!link ? (
        <div className="mt-4">
          <ErrorState
            title="No device link at that address"
            message="It may have been used already, or it has expired — fifteen minutes is the whole of its authority. Run fidscript login again on the terminal and follow the new link."
          />
        </div>
      ) : (
        <div className="mt-4">
          <DeviceLinkPanel
            link={link}
            linkKey={key!}
            userEmail={user.email}
            scopes={scopes}
          />
        </div>
      )}
    </AuthCard>
  );
}
