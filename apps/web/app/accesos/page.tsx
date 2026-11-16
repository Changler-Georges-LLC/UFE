import Link from 'next/link';
import { redirect } from 'next/navigation';
import { accessLine, type AccessLogEntry } from '@/lib/access-log';
import { format, MESSAGES } from '@/lib/i18n';
import { accountName, type LedgerAccount } from '@/lib/ledger';
import { getLocale } from '@/lib/locale.server';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

/**
 * US-033 / E31 / AC-31.2, AC-31.4: who was refused something private here, and every professional seat's
 * grant, extension, expiry and revocation — newest first, for the owner.
 */
export default async function AccessLogPage() {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.accessLog;
  const detail = await apiGet<{ space: Omit<SpaceSummary, 'isActive'> }>(`/v1/spaces/${spaceId}`);
  if (!detail.ok) redirect('/inicio');
  const { space } = detail.data;
  const head = (
    <div className="page-head">
      <Link href="/inicio" className="back-link">
        {t.back}
      </Link>
      <h1>{t.title}</h1>
      <p className="hint-text">{t.lead}</p>
    </div>
  );
  if (space.role !== 'owner') {
    return (
      <div className="dash">
        {head}
        <p className="notice notice-info">{t.ownerOnly}</p>
      </div>
    );
  }
  const [log, accounts] = await Promise.all([
    apiGet<{ entries: AccessLogEntry[] }>(`/v1/spaces/${spaceId}/access-log`),
    apiGet<{ accounts: LedgerAccount[] }>(`/v1/spaces/${spaceId}/accounts`),
  ]);
  const entries = log.ok ? log.data.entries : [];
  const names = new Map((accounts.ok ? accounts.data.accounts : []).map((a) => [a.id, accountName(a, m.accountNames)]));
  const tag = locale === 'es' ? 'es-DO' : locale;
  const moment = (iso: string) => new Intl.DateTimeFormat(tag, { dateStyle: 'medium', timeStyle: 'short', timeZone: space.timezone }).format(new Date(iso));
  const day = (iso: string) => new Intl.DateTimeFormat(tag, { dateStyle: 'long', timeZone: space.timezone }).format(new Date(iso));

  return (
    <div className="dash">
      {head}
      <section className="card wide-card" aria-labelledby="log-title">
        <h2 id="log-title">{t.listTitle}</h2>
        {entries.length === 0 ? (
          <p className="hint-text">{t.empty}</p>
        ) : (
          <ul className="entries">
            {entries.map((e) => {
              const line = accessLine(e);
              return (
                <li key={e.id} className="entry-row">
                  <span className="entry-main">
                    <span className="person-name">
                      {format(t.lines[line], {
                        who: e.who?.email ?? t.someone,
                        date: e.seatExpiresAt ? day(e.seatExpiresAt) : '',
                        account: names.get(e.targetId) ?? t.privateAccount,
                      })}
                    </span>
                    <span className="hint-text">{moment(e.at)}</span>
                  </span>
                  {e.outcome === 'refused' || e.outcome === 'expired' ? <span className="tag tag-orange">{t.outcomes[e.outcome]}</span> : null}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
