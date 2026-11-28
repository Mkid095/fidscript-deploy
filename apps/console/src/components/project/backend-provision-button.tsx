'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';

import { provisionInstantAppAction } from '@/app/(project)/projects/[projectId]/backend/actions';

/**
 * The "Create Instant backend" button, on the backend screen.
 *
 * It asks the platform for the application's backend through the server
 * action, and re-reads the screen with what is true after.
 */
export function BackendProvisionButton({ projectId }: { projectId: string }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const provision = () => {
    setError(null);
    startTransition(async () => {
      const result = await provisionInstantAppAction(projectId);
      if (result.error) {
        setError(result.error);
        return;
      }
      router.refresh();
    });
  };

  return (
    <div className="flex items-center gap-3">
      <button
        type="button"
        onClick={provision}
        disabled={pending}
        className="rounded-md bg-orange-500 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-orange-600 disabled:opacity-40"
      >
        {pending ? 'Creating…' : 'Create Instant backend'}
      </button>
      {error ? (
        <p className="text-xs text-rose-600 dark:text-rose-400">{error}</p>
      ) : null}
    </div>
  );
}
