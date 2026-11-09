import Link from 'next/link';
import { redirect } from 'next/navigation';
import { DisconnectButton } from '@/components/DisconnectButton';
import { FreshnessLabel } from '@/components/FreshnessLabel';
import type { Connection, Provider, ProviderBalance } from '@/lib/connections';
import { formatMinor } from '@/lib/money';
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
  const [detail, list, providers, balanceRes] = await Promise.all([
    apiGet<{ space: Omit<SpaceSummary, 'isActive'> }>(`/v1/spaces/${spaceId}`),
    apiGet<{ connections: Connection[] }>(`/v1/spaces/${spaceId}/connections`),
    apiGet<{ providers: Provider[] }>('/v1/connections/providers'),
    apiGet<{ balances: ProviderBalance[] }>(`/v1/spaces/${spaceId}/provider-balances`),
  ]);
  const balances = balanceRes.ok ? balanceRes.data.balances : [];
  // One instant for every label on the page.
  const now = new Date();
  if (!detail.ok) redirect('/inicio');
  const manages = detail.data.space.role === 'owner' || detail.data.space.role === 'administrator';
  const connections = list.ok ? list.data.connections : [];
  const tag = locale === 'es' ? 'es-DO' : locale;
  const day = (iso: string) => new Intl.DateTimeFormat(tag, { dateStyle: 'long', timeZone: 'America/Santo_Domingo' }).format(new Date(iso));
  const moment = (iso: string) => new Intl.DateTimeFormat(tag, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Santo_Domingo' }).format(new Date(iso));
  const reasonOf = (r: string | null) => (r && r in t.reasons ? t.reasons[r as keyof typeof t.reasons] : r);
  /** FR-236: who ended it, why, and when — in words. */
  const endedText = (c: Connection) => {
    if (!c.ended) return null;
    const who =
      c.ended.kind === 'suspended'
        ? t.suspendedBy[c.ended.actor === 'provider' ? 'provider' : 'platform']
        : c.ended.actor === 'user'
          ? format(t.endedBy.user, { who: c.events.findLast((e) => e.kind === 'revoked')?.actorEmail ?? t.someone })
          : t.endedBy[c.ended.actor];
    const why = c.ended.kind === 'revoked' ? reasonOf(c.ended.reason) : null;
    return [who, why, moment(c.ended.at)].filter(Boolean).join(' · ');
  };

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
                      {t.holders[c.holder]} · {t.scopesLabel}: {c.scopes.map((s) => t.scopes[s].reads).join(' · ')}
                    </span>
                    {c.status !== 'revoked' && <span className="hint-text">{format(t.until, { date: day(c.expiresAt) })}</span>}
                    <span className="hint-text">{format(t.consentedBy, { email: c.consentedBy, date: day(c.consentedAt) })}</span>
                    <span className="hint-text">{format(t.notice, { version: c.noticeVersion })}</span>
                    <span className="hint-text">{c.lastReadAt ? format(t.lastRead, { date: moment(c.lastReadAt), n: String(c.facts) }) : t.neverRead}</span>
                    {c.ended && <span className="notice notice-info connection-ended">{endedText(c)}</span>}
                    {c.status === 'revoked' && c.facts > 0 && <span className="hint-text">{t.kept}</span>}
                    {manages && c.reconsentRequired && (
                      <Link href={`/conexiones/${c.id}/aviso`} className="btn btn-primary btn-small">
                        {t.reconsentLink}
                      </Link>
                    )}
                    {manages && c.status !== 'revoked' && <DisconnectButton spaceId={spaceId} connectionId={c.id} provider={c.provider.name} t={t} />}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
        {connections.length > 0 && (
          <section className="card wide-card" aria-labelledby="balances-title">
            <h2 id="balances-title">{t.balances.title}</h2>
            <p className="hint-text">{t.balances.lead}</p>
            {balances.length === 0 ? (
              <p className="hint-text">{t.balances.none}</p>
            ) : (
              <ul className="entries">
                {balances.map((b) => (
                  <li key={`${b.connectionId}:${b.account.ref}`} className="entry-row">
                    <div className="entry-main">
                      <span className="person-name">{b.account.name ? format(t.balances.account, { name: b.account.name, last4: b.account.last4 ?? '' }) : format(t.balances.unnamed, { ref: b.account.ref })}</span>
                      <span className="hint-text">
                        {b.provider.name} · {format(t.balances.asOf, { date: day(`${b.asOf}T12:00:00Z`) })}
                      </span>
                      <FreshnessLabel fact={b} provider={b.provider.name} now={now} locale={locale} t={t.balances} />
                    </div>
                    <span className="entry-amount">{formatMinor(b.amountMinor, b.currency, locale)}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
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
