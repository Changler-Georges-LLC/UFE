import { redirect } from 'next/navigation';
import { SignInForm } from '@/components/SignInForm';
import { getMessages } from '@/lib/locale.server';
import { getCurrentSession } from '@/lib/session.server';

export default async function SignInPage() {
  if (await getCurrentSession()) redirect('/inicio');
  const { m } = await getMessages();
  return (
    <div className="auth">
      <SignInForm m={m.signIn} />
    </div>
  );
}
