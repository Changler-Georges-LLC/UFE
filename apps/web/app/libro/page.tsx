import Link from 'next/link';
import { redirect } from 'next/navigation';
import { DetailedEntryForm } from '@/components/DetailedEntryForm';
import { MovementForm } from '@/components/MovementForm';
import { ReverseEntry } from '@/components/ReverseEntry';
import { TransferForm } from '@/components/TransferForm';
import { format, MESSAGES } from '@/lib/i18n';
import {
  accountName,
  canBeReversed,
  describeMovement,
  entryTotalMinor,
  type LedgerAccount,
  type LedgerEntry,
  TYPE_ORDER,
} from '@/lib/ledger';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

interface SpaceDetail {
  space: Omit<SpaceSummary, 'isActive'>;
  permissions: { canPost: boolean; canManageAccounts: boolean; canAddAccounts: boolean };
}

/** US-009: the active space's books — record a movement, see the accounts, see what moved. */
export default async function LedgerPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const mode = (await searchParams).modo;
  const detailed = mode === 'detallado';
  const transfer = mode === 'transferencia';
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.ledger;

  const [detail, accountsRes, entriesRes] = await Promise.all([
    apiGet<SpaceDetail>(`/v1/spaces/${spaceId}`),
    apiGet<{ accounts: LedgerAccount[] }>(`/v1/spaces/${spaceId}/accounts`),
    apiGet<{ entries: LedgerEntry[] }>(`/v1/spaces/${spaceId}/entries?limit=20`),
  ]);
  if (!detail.ok || !accountsRes.ok) redirect('/inicio');
  const { space, permissions } = detail.data;
  const accounts = accountsRes.data.accounts;
  const entries = entriesRes.ok ? entriesRes.data.entries : [];
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const nameOf = (id: string) => {
    const a = byId.get(id);
    return a ? accountName(a, m.accountNames) : '—';
  };
  const money = (minor: string) => formatMinor(minor, space.functionalCurrency, locale);
  const spaceName = space.kind === 'personal' ? m.spaceKinds.personal : (space.name ?? '');
  // US-033: in a shared space, a member's private accounts are theirs alone and add to no total.
  const shared = space.kind !== 'personal';
  const hasPrivate = shared && accountsRes.data.accounts.some((a) => a.visibility !== 'space' && !a.isGroup && !a.archived);
  // "Today" in the space's own time zone, not the server's.
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(new Date());
  const dateFmt = new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { dateStyle: 'medium', timeZone: 'UTC' });

  return (
    <div className="dash">
      <div className="page-head">
        <Link href="/inicio" className="back-link">
          {t.back}
        </Link>
        <h1>{format(t.title, { space: spaceName })}</h1>
      </div>

      <div className="dash-grid">
        <div className="stack-lg">
          <section className="card wide-card" aria-labelledby="entries-title">
            <h2 id="entries-title">{t.entriesTitle}</h2>
            {entries.length === 0 ? (
              <p className="hint-text">{t.entriesEmpty}</p>
            ) : (
              <ul className="entries">
                {entries.map((entry) => {
                  const mv = describeMovement(entry);
                  const r = t.reversal;
                  return (
                    <li key={entry.id} className={`entry-row ${entry.reversedByEntryId ? 'is-reversed' : ''}`}>
                      <span className="entry-main">
                        <span className="person-name">
                          {/* US-062: the entry opens on its own page, its documents one action away. */}
                          <Link href={`/libro/asientos/${entry.id}`}>{entry.description}</Link>
                          {entry.isTransfer && <span className="tag tag-blue">{t.transfer.tag}</span>}
                          {entry.reversesEntryId && <span className="tag tag-orange">{r.reversalTag}</span>}
                          {entry.reversedByEntryId && <span className="tag">{r.reversedTag}</span>}
                        </span>
                        <span className="hint-text">
                          {dateFmt.format(new Date(`${entry.date}T00:00:00Z`))} ·{' '}
                          {mv
                            ? format(t.fromTo, { from: nameOf(mv.fromId), to: nameOf(mv.toId) })
                            : format(t.lines, { count: String(entry.lines.length) })}
                          {entry.reversalReason &&
                            ` · ${format(r.reasonShown, { reason: r.reasons[entry.reversalReason] })}${entry.reversalNote ? ` — ${entry.reversalNote}` : ''}`}
                        </span>
                      </span>
                      <span className="num entry-amount">{money(entryTotalMinor(entry))}</span>
                      {permissions.canPost && canBeReversed(entry) && (
                        <ReverseEntry spaceId={space.id} entryId={entry.id} description={entry.description} m={r} />
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <section className="card wide-card" aria-labelledby="accounts-title">
            <div className="card-head">
              <h2 id="accounts-title">{t.accountsTitle}</h2>
              <span className="card-head-actions">
                <Link href="/libro/categorias" className="btn btn-ghost btn-small">
                  {m.categories.link}
                </Link>
                {permissions.canAddAccounts && (
                  <Link href="/libro/cuentas/nueva" className="btn btn-ghost btn-small">
                    + {m.moneyAccounts.add}
                  </Link>
                )}
              </span>
            </div>
            {hasPrivate && <p className="hint-text">{m.moneyAccounts.privateNote}</p>}
            {TYPE_ORDER.map((type) => {
              const list = accounts.filter((a) => a.type === type && !a.isGroup && !a.archived);
              const group = accounts.find((a) => a.type === type && a.isGroup && !a.parentId);
              if (list.length === 0) return null;
              return (
                <div key={type} className="account-group">
                  <h3>
                    {group ? (
                      <Link href={`/libro/cuentas/${group.id}`} className="account-link">
                        <span>{t.types[type]}</span>
                        <span className="num">{money(group.balanceMinor)}</span>
                      </Link>
                    ) : (
                      t.types[type]
                    )}
                  </h3>
                  <ul className="accounts">
                    {list.map((a) => (
                      <li key={a.id}>
                        {/* US-012: every figure opens to the entries behind it. */}
                        <Link href={`/libro/cuentas/${a.id}`} className="account-link">
                          <span>
                            {accountName(a, m.accountNames)}
                            {shared && a.visibility !== 'space' && <span className="tag tag-private">{m.moneyAccounts.privateTag}</span>}
                            {a.institution && <span className="hint-text block">{a.institution}</span>}
                            {/* FR-024: an account in another currency shows its own balance; the books carry it in pesos. */}
                            {a.foreignBalanceMinor != null && a.currency && <span className="hint-text block">{formatMinor(a.foreignBalanceMinor, a.currency, locale)}</span>}
                          </span>
                          <span className={`num ${a.balanceMinor.startsWith('-') ? 'negative' : ''}`}>
                            {money(a.balanceMinor)}
                          </span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
            {(() => {
              const archived = accounts.filter((a) => a.archived && !a.isGroup);
              if (archived.length === 0) return null;
              return (
                <details className="archived-accounts">
                  <summary>{format(m.moneyAccounts.archivedTitle, { count: String(archived.length) })}</summary>
                  <ul className="accounts">
                    {archived.map((a) => (
                      <li key={a.id}>
                        <Link href={`/libro/cuentas/${a.id}`} className="account-link">
                          <span>{accountName(a, m.accountNames)}</span>
                          <span className="num">{money(a.balanceMinor)}</span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                </details>
              );
            })()}
          </section>
        </div>

        {permissions.canPost ? (
          <div className="form-column">
            <nav className="mode-tabs" aria-label={t.formTitle}>
              <Link href="/libro" aria-current={detailed || transfer ? undefined : 'page'}>
                {t.modeMovement}
              </Link>
              <Link href="/libro?modo=transferencia" aria-current={transfer ? 'page' : undefined}>
                {t.modeTransfer}
              </Link>
              <Link href="/libro?modo=detallado" aria-current={detailed ? 'page' : undefined}>
                {t.modeDetailed}
              </Link>
            </nav>
            {transfer ? (
              <TransferForm
                spaceId={space.id}
                currency={space.functionalCurrency}
                accounts={accounts}
                today={today}
                locale={locale}
                m={t}
                names={m.accountNames}
              />
            ) : detailed ? (
              <DetailedEntryForm
                spaceId={space.id}
                currency={space.functionalCurrency}
                accounts={accounts}
                today={today}
                locale={locale}
                m={t}
                names={m.accountNames}
              />
            ) : (
              <MovementForm
                spaceId={space.id}
                currency={space.functionalCurrency}
                accounts={accounts}
                today={today}
                locale={locale}
                m={t}
                names={m.accountNames}
              />
            )}
          </div>
        ) : (
          <div className="notice notice-info">{t.readOnly}</div>
        )}
      </div>
    </div>
  );
}
