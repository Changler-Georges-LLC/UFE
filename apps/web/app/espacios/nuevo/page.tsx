import { redirect } from 'next/navigation';
import { NewHouseholdForm } from '@/components/NewHouseholdForm';
import { getMessages } from '@/lib/locale.server';
import { getCurrentSession } from '@/lib/session.server';

export default async function NewHouseholdPage() {
  if (!(await getCurrentSession())) redirect('/entrar');
  const { m } = await getMessages();
  return (
    <div className="auth">
      <NewHouseholdForm m={m.newHousehold} />
    </div>
  );
}
