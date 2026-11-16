import { redirect } from 'next/navigation';
import { NewSpaceForm, type SharedSpaceKind } from '@/components/NewSpaceForm';
import { getMessages } from '@/lib/locale.server';
import { getCurrentSession } from '@/lib/session.server';

/** /espacios/nuevo?tipo=hogar (default) or ?tipo=negocio */
export default async function NewSpacePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (!(await getCurrentSession())) redirect('/entrar');
  const { m } = await getMessages();
  const kind: SharedSpaceKind = (await searchParams).tipo === 'negocio' ? 'business' : 'household';
  return (
    <div className="auth">
      <NewSpaceForm key={kind} kind={kind} m={kind === 'business' ? m.newBusiness : m.newHousehold} />
    </div>
  );
}
