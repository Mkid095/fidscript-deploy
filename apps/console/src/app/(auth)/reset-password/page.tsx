import { Suspense } from 'react';

import { ResetPasswordForm } from '@/components/auth/reset-password-form';
import { AuthCard } from '@/components/auth/auth-card';

export const metadata = { title: 'Choose a new password' };

export default function ResetPasswordPage() {
  return (
    <Suspense fallback={<p className="text-sm text-text-muted">Loading…</p>}>
      <AuthCard>
        <ResetPasswordForm />
      </AuthCard>
    </Suspense>
  );
}
