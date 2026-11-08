import Link from 'next/link';
import { redirect } from 'next/navigation';
import { SectionNav } from '@/components/SectionNav';
import { MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import { getCurrentSession, getSpaces } from '@/lib/session.server';

/** US-070 / FR-140: all of UFE from one place, one link away on every screen. */
export default async function MenuPage() {
  const session = await getCurrentSession();
  if (!session) redirect('/entrar');
  const m = MESSAGES[await getLocale()];
  const spaces = await getSpaces();
  const active = spaces.find((s) => s.isActive) ?? spaces[0];
  return (
    <div className="dash">
      <div className="page-head">
        <Link href="/inicio" className="back-link">
          {m.settings.back}
        </Link>
        <h1>{m.nav.menuTitle}</h1>
        <p className="hint-text">{m.nav.menuLead}</p>
      </div>
      {active && (
        <div className="card wide-card">
          <SectionNav space={{ id: active.id, kind: active.kind, role: active.role }} m={m.nav} headingLevel={2} />
        </div>
      )}
    </div>
  );
}
