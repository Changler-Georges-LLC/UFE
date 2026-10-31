import { ResetPasswordForm } from '@/components/ResetPasswordForm';
import { getMessages } from '@/lib/locale.server';

export default async function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { m } = await getMessages();
  const raw = (await searchParams).token;
  const token = typeof raw === 'string' && raw.length > 0 ? raw : null;
  return (
    <div className="auth">
      <ResetPasswordForm token={token} m={m.reset} />
    </div>
  );
}
