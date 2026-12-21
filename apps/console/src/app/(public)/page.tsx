import { redirect } from 'next/navigation';

import { getPlatformDomain, sessionUser } from '@/lib/api/platform';
import { NewLanding } from '@/components/landing/new-landing';

/**
 * The platform's front door.
 *
 * It says what the platform is — a control plane that installs applications
 * once — and it is the way in. An operator who is **already signed in** has
 * no business on a marketing page: they are in the platform, and the
 * platform's front door is the overview.
 *
 * The install line is domain-driven: this instance's own platform domain is
 * passed down so a self-hosted install points at ITS OWN installer rather
 * than fidscript.com — the platform is not dependent on that domain.
 */
export default async function LandingPage() {
  const user = await sessionUser();
  if (user) redirect('/overview');

  const domain = await getPlatformDomain().catch(() => null);
  return <NewLanding platformDomain={domain} />;
}
