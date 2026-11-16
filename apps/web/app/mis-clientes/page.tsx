import Link from 'next/link';
import { redirect } from 'next/navigation';
import { OpenClient } from '@/components/ReviewForms';
import { format, MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import type { Client } from '@/lib/review';
import { apiGet, getCurrentSession } from '@/lib/session.server';

/**
 * E31 / US-131 / FR-308: the businesses a professional has a seat in, one by one — what they raised and
 * where each close stands. Each client's books stay its own: no figures here, nothing added across them.
 */
export default async function ClientsPage() {
  const session = await getCurrentSession();
  if (!session) redirect('/entrar');
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.myClients;
  const res = await apiGet<{ clients: Client[] }>('/v1/me/clients');
  const clients = res.ok ? res.data.clients : [];
  const tag = locale === 'es' ? 'es-DO' : locale;
  const day = (iso: string) => new Intl.DateTimeFormat(tag, { dateStyle: 'long', timeZone: 'America/Santo_Domingo' }).format(new Date(iso));
  return (
    <div className="dash">
      <div className="page-head">
        <Link href="/inicio" className="back-link">
          {t.back}
        </Link>
        <h1>{t.title}</h1>
        <p className="hint-text">{t.lead}</p>
      </div>
      {clients.length === 0 ? (
        <p className="card wide-card hint-text">{t.none}</p>
      ) : (
        <ul className="card-list">
          {clients.map((c) => (
            <li key={c.spaceId} className="card wide-card stack">
              <div className="card-head">
                <h2>{c.name ?? '—'}</h2>
                <OpenClient spaceId={c.spaceId} label={t.open} />
              </div>
              <p className="hint-text">{format(t.seatUntil, { date: day(c.seatExpiresAt) })}</p>
              <p>{format(t.raised, { flags: String(c.openFlags), requests: String(c.openRequests), answered: String(c.answered) })}</p>
              <p className="hint-text">
                {c.lastClosedMonth ? format(t.lastClosed, { month: c.lastClosedMonth }) : t.neverClosed}
                {c.latestPreparation && ` · ${format(c.latestPreparation.closed ? t.preparedClosed : t.preparedOpen, { month: c.latestPreparation.month })}`}
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
