import { VerifyEmail } from '@/components/VerifyEmail';
import { getMessages } from '@/lib/locale.server';

export default async function VerifyPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { m } = await getMessages();
  const raw = (await searchParams).token;
  const token = typeof raw === 'string' && raw.length > 0 ? raw : null;
  return (
    <div className="auth">
      <VerifyEmail token={token} m={m.verify} />
    </div>
  );
}
