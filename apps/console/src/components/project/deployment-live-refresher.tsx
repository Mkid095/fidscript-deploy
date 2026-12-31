'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

/**
 * Keeps the deployments page in step with the scheduler.
 *
 * The page fetches the deployment list once on load and hands it to the
 * production card and the history table, so those views freeze on whatever
 * state they saw (a build sitting on "Deploying" until a manual reload).
 * The queue strip already polls on its own; this refresher is what keeps the
 * list + production card live too.
 *
 * While a deployment is in flight it nudges the page to re-fetch every few
 * seconds so QUEUED → BUILDING → DEPLOYING → SUCCESS advances on screen.
 * When the queue is quiet it still re-fetches, more gently, so a build that
 * was just kicked off (auto-deploy on push, another tab) shows up without a
 * full reload. The refresh is skipped while the tab is hidden so a parked
 * monitor doesn't burn requests.
 */
export function DeploymentLiveRefresher({ inFlight }: { inFlight: boolean }) {
  const router = useRouter();

  useEffect(() => {
    const everyMs = inFlight ? 5000 : 15000;
    const id = setInterval(() => {
      if (typeof document === 'undefined') return;
      if (document.visibilityState === 'visible') router.refresh();
    }, everyMs);
    return () => clearInterval(id);
  }, [inFlight, router]);

  return null;
}
