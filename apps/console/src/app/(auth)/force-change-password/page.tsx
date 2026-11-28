import { ForceChangePasswordForm } from '@/components/auth/force-change-password-form';
import { AuthCard } from '@/components/auth/auth-card';

export const metadata = { title: 'Choose a new password' };

export default function ForceChangePasswordPage() {
  return <AuthCard>
        <ForceChangePasswordForm />
      </AuthCard>;
}
