import { RegisterForm } from '@/components/auth/register-form';
import { AuthCard } from '@/components/auth/auth-card';

export const metadata = { title: 'Create an account' };

export default function RegisterPage() {
  return (
  <AuthCard>
    <RegisterForm />
  </AuthCard>
);
}
