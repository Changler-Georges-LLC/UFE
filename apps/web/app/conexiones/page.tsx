import Link from 'next/link';
import { redirect } from 'next/navigation';
import type { Connection, Provider } from '@/lib/connections';
import { format, MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

/**
 * E22 / US-104: what this space lets outside providers read — each connection with what it reads,
 * who agreed, under which notice, and until when.
 */
export default async function ConnectionsPage() {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.connections;
  const [detail, list, providers] = await Promise.all([
    apiGet<{ space: Omit<SpaceSummary, 'isActive'> }>(`/v1/spaces/${spaceId}`),
    apiGet<{ connections: Connection[] }>(`/v1/spaces/${spaceId}/connections`),
    apiGet<{ providers: Provider[] }>('/v1/connections/providers'),
  ]);
  if (!detail.ok) redirect('/inicio');
  const manages = detail.data.space.role === 'owner' || detail.data.space.role === 'administrator';
  const connections = list.ok ? list.data.connections : [];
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
      <div className="dash-grid">
        <section className="card wide-card" aria-labelledby="connections-title">
          <h2 id="connections-title" className="visually-hidden">
            {t.title}
          </h2>
          {connections.length === 0 ? (
            <p className="hint-text">{t.none}</p>
          ) : (
            <ul className="entries">
              {connections.map((c) => (
                <li key={c.id} className="entry-row connection-row">
                  <div className="entry-main">
                    <span className="person-name">
                      {c.provider.name} {c.provider.testMode && <span className="tag tag-orange">{t.testMode}</span>} <span className={c.status === 'active' ? 'tag tag-blue' : 'tag'}>{t.status[c.status]}</span>
                    </span>
                    <span className="hint-text">
                      {t.scopesLabel}: {c.scopes.map((s) => t.scopes[s].reads).join(' · ')}
                    </span>
                    <span className="hint-text">{format(t.until, { date: day(c.expiresAt) })}</span>
                    <span className="hint-text">{format(t.consentedBy, { email: c.consentedBy, date: day(c.consentedAt) })}</span>
                    <span className="hint-text">{format(t.notice, { version: c.noticeVersion })}</span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="card" aria-labelledby="providers-title">
          <h2 id="providers-title">{t.providersTitle}</h2>
          {!providers.ok || providers.data.providers.length === 0 ? (
            <p className="hint-text">{t.noProviders}</p>
          ) : !manages ? (
            <p className="hint-text">{t.onlyManagers}</p>
          ) : (
            <div className="stack">
              {providers.data.providers.map((p) => (
                <Link key={p.key} href={`/conexiones/nueva?proveedor=${encodeURIComponent(p.key)}`} className="btn btn-primary btn-block">
                  {format(t.connect, { provider: p.name })}
                </Link>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
