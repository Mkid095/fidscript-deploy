import { redirect } from 'next/navigation';

import { sessionUser } from '@/lib/api/platform';
import { NewLanding } from '@/components/landing/new-landing';

/**
 * The platform's front door.
 *
 * It says what the platform is — a control plane that installs applications
 * once — and it is the way in. An operator who is **already signed in** has
 * no business on a marketing page: they are in the platform, and the
 * platform's front door is the overview.
 */
export default async function LandingPage() {
  const user = await sessionUser();
  if (user) redirect('/overview');

  return <NewLanding />;
}
