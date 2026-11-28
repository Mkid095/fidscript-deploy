import { Suspense } from 'react';

import { VerifyEmailPanel } from '@/components/auth/verify-email-panel';
import { AuthCard } from '@/components/auth/auth-card';

export const metadata = { title: 'Confirm your email' };

export default function VerifyEmailPage() {
  return (
    <Suspense
      fallback={<p className="text-sm text-text-muted">Checking your link…</p>}
    >
      <AuthCard>
        <VerifyEmailPanel />
      </AuthCard>
    </Suspense>
  );
}
