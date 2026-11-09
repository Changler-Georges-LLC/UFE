import Link from 'next/link';
import { redirect } from 'next/navigation';
import { DisconnectButton } from '@/components/DisconnectButton';
import { FreshnessLabel } from '@/components/FreshnessLabel';
import { ConflictDecision } from '@/components/ConflictDecision';
import { FigureLabel } from '@/components/FigureLabel';
import { LinkAccount } from '@/components/LinkAccount';
import type { Comparison, Connection, Provider, ProviderBalance, ProviderTransaction } from '@/lib/connections';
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
  const [detail, list, providers, balanceRes, txRes, cmpRes, accountRes] = await Promise.all([
    apiGet<{ space: Omit<SpaceSummary, 'isActive'> }>(`/v1/spaces/${spaceId}`),
    apiGet<{ connections: Connection[] }>(`/v1/spaces/${spaceId}/connections`),
    apiGet<{ providers: Provider[] }>('/v1/connections/providers'),
    apiGet<{ balances: ProviderBalance[] }>(`/v1/spaces/${spaceId}/provider-balances`),
    apiGet<{ transactions: ProviderTransaction[] }>(`/v1/spaces/${spaceId}/provider-transactions`),
    apiGet<{ comparisons: Comparison[] }>(`/v1/spaces/${spaceId}/figure-conflicts`),
    apiGet<{ accounts: { id: string; name: string | null; type: string; moneyKind: string | null; isGroup: boolean; archived: boolean; templateKey: string | null }[] }>(`/v1/spaces/${spaceId}/accounts`),
  ]);
  const transactions = txRes.ok ? txRes.data.transactions : [];
  const comparisons = cmpRes.ok ? cmpRes.data.comparisons : [];
  // Only open money accounts can stand for a bank account (FR-241).
  const linkable = (accountRes.ok ? accountRes.data.accounts : [])
    .filter((a) => a.type === 'asset' && a.moneyKind && !a.isGroup && !a.archived)
    .map((a) => ({ id: a.id, name: a.name ?? (a.templateKey && a.templateKey in m.accountNames ? m.accountNames[a.templateKey as keyof typeof m.accountNames] : a.templateKey) ?? '' }));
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
                      {manages && (
                        <LinkAccount
                          spaceId={spaceId}
                          connectionId={b.connectionId}
                          accountRef={b.account.ref}
                          linkedTo={comparisons.find((c) => c.link.connectionId === b.connectionId && c.link.accountRef === b.account.ref)?.link.accountId ?? null}
                          options={linkable}
                          t={t.link}
                        />
                      )}
                    </div>
                    <span className="entry-amount">{formatMinor(b.amountMinor, b.currency, locale)}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
        {balances.length > 0 && (
          <section className="card wide-card" aria-labelledby="compare-title">
            <h2 id="compare-title">{t.compare.title}</h2>
            <p className="hint-text">{t.compare.lead}</p>
            {comparisons.length === 0 ? (
              <p className="hint-text">{t.compare.none}</p>
            ) : (
              <ul className="entries">
                {comparisons.map((c) => {
                  const money = (minor: string) => formatMinor(minor.replace('-', ''), detail.data.space.functionalCurrency ?? 'DOP', locale);
                  const missing = BigInt(c.differenceMinor) > 0n;
                  return (
                    <li key={c.link.id} className="entry-row">
                      <div className="entry-main">
                        <span className="person-name">{c.link.accountName}</span>
                        <div className="compare-sides">
                          <div className="compare-side">
                            <span className="hint-text">{format(t.compare.provider, { provider: c.provider.source })}</span>
                            <span className="num">{formatMinor(c.provider.amountMinor, detail.data.space.functionalCurrency ?? 'DOP', locale)}</span>
                            <FreshnessLabel fact={c.provider} provider={c.provider.source} now={now} locale={locale} t={t.balances} />
                          </div>
                          <div className="compare-side">
                            <span className="hint-text">{t.compare.mine}</span>
                            <span className="num">{formatMinor(c.mine.amountMinor, detail.data.space.functionalCurrency ?? 'DOP', locale)}</span>
                            <FigureLabel label="computed" source={t.compare.entries} m={m.figureLabels} />
                          </div>
                        </div>
                        {c.agrees ? (
                          <span className="hint-text">{t.compare.agrees}</span>
                        ) : (
                          <>
                            <span className="person-name">{format(t.compare.difference, { amount: money(c.differenceMinor) })}</span>
                            <span className="hint-text">
                              {format(missing ? t.compare.ifProvider : t.compare.ifProviderOver, { amount: money(c.differenceMinor), balance: money(c.effects.providerCorrect.balanceMinor) })}
                            </span>
                            <span className="hint-text">{format(t.compare.ifMine, { amount: money(c.effects.mineCorrect.bankOffByMinor) })}</span>
                            {c.decision ? (
                              <>
                                <span className="notice notice-info">
                                  {format(t.compare.decided, { decision: t.compare.decisions[c.decision.decision], date: day(c.decision.decidedAt) })}
                                  {c.decision.note ? ` · ${c.decision.note}` : ''}
                                </span>
                                {c.decision.decision === 'provider_correct' && <span className="hint-text">{t.compare.providerNext}</span>}
                              </>
                            ) : (
                              manages && <ConflictDecision spaceId={spaceId} linkId={c.link.id} providerFactId={c.providerFactId} t={t.compare} />
                            )}
                          </>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        )}
        {connections.length > 0 && (
          <section className="card wide-card" aria-labelledby="transactions-title">
            <h2 id="transactions-title">{t.transactions.title}</h2>
            <p className="hint-text">{t.transactions.lead}</p>
            {transactions.length === 0 ? (
              <p className="hint-text">{t.transactions.none}</p>
            ) : (
              <ul className="entries">
                {transactions.map((x) => (
                  <li key={x.id} id={`f-${x.id}`} className="entry-row">
                    <div className="entry-main">
                      <span className="person-name">{x.description}</span>
                      <span className="hint-text">
                        {day(`${x.date}T12:00:00Z`)} · {x.accountRef}
                      </span>
                      <FreshnessLabel fact={x} provider={(providers.ok ? providers.data.providers.find((p) => p.key === x.provider)?.name : null) ?? x.provider} now={now} locale={locale} t={t.balances} />
                      {x.duplicates.map((d) => (
                        <span key={d.id} className="hint-text">
                          {format(t.transactions.repeat, { ref: d.providerRef })}
                        </span>
                      ))}
                    </div>
                    <span className="entry-amount">{formatMinor(x.amountMinor, x.currency, locale)}</span>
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
