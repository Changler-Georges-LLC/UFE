import { RegisterForm } from '@/components/RegisterForm';
import { getMessages } from '@/lib/locale.server';

export default async function RegisterPage() {
  const { locale, m } = await getMessages();
  return (
    <div className="auth">
      <RegisterForm locale={locale} m={{ register: m.register, checkEmail: m.checkEmail }} />
    </div>
  );
}
