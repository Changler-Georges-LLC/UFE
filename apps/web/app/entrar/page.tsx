import { redirect } from 'next/navigation';
import { SignInForm } from '@/components/SignInForm';
import { getMessages } from '@/lib/locale.server';
import { safeNext } from '@/lib/redirect';
import { getCurrentSession } from '@/lib/session.server';

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const next = safeNext((await searchParams).next);
  if (await getCurrentSession()) redirect(next);
  const { m } = await getMessages();
  return (
    <div className="auth">
      <SignInForm m={m.signIn} next={next} />
    </div>
  );
}
