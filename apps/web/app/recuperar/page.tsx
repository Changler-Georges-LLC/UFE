import { ForgotPasswordForm } from '@/components/ForgotPasswordForm';
import { getMessages } from '@/lib/locale.server';

export default async function ForgotPasswordPage() {
  const { m } = await getMessages();
  return (
    <div className="auth">
      <ForgotPasswordForm m={m.forgot} />
    </div>
  );
}
