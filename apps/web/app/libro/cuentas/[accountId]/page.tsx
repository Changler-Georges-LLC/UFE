import Link from 'next/link';
import { ArchiveAccountButton } from '@/components/ArchiveAccountButton';
import { CashCountForm } from '@/components/CashCountForm';
import { notFound, redirect } from 'next/navigation';
import { format, MESSAGES } from '@/lib/i18n';
import { accountName, type AccountType, type CashCountReason, type ReversalReason } from '@/lib/ledger';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';
import { AccountSharing } from '@/components/AccountSharing';
import type { LedgerAccount } from '@/lib/ledger';

interface DrillLine {
  lineId: string;
  entryId: string;
  date: string;
  description: string;
  effectMinor: string;
  runningBalanceMinor: string;
  reversesEntryId: string | null;
  reversedByEntryId: string | null;
  reversalReason: ReversalReason | null;
}

interface DrillDown {
  account: {
    id: string;
    code: string;
    type: AccountType;
    templateKey: string | null;
    name: string | null;
    isGroup: boolean;
    institution: string | null;
    moneyKind: string | null;
    archived: boolean;
  };
  currency: string;
  balanceMinor: string;
  totalLines: number;
  lines: DrillLine[];
  nextCursor: string | null;
}

interface CashCount {
  id: string;
  date: string;
  expectedMinor: string;
  countedMinor: string;
  varianceMinor: string;
  reason: CashCountReason | null;
  note: string | null;
}

/** US-012 / FR-023: any balance opens to the exact lines that produced it. */
export default async function AccountPage({
  params,
  searchParams,
}: {
  params: Promise<{ accountId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const { accountId } = await params;
  const rawCursor = (await searchParams).cursor;
  const cursor = typeof rawCursor === 'string' ? rawCursor : null;
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.ledger;
  const a = t.account;

  const spaceId = session.activeSpaceId;
  const base = `/v1/spaces/${spaceId}/accounts/${encodeURIComponent(accountId)}/lines`;
  const [res, detail, countsRes, accountsRes] = await Promise.all([
    apiGet<DrillDown>(`${base}?limit=50${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`),
    apiGet<{ space: SpaceSummary; permissions: { canManageAccounts: boolean; canPost: boolean } }>(`/v1/spaces/${spaceId}`),
    apiGet<{ counts: CashCount[] }>(`/v1/spaces/${spaceId}/accounts/${encodeURIComponent(accountId)}/cash-counts`),
    apiGet<{ accounts: LedgerAccount[] }>(`/v1/spaces/${spaceId}/accounts`),
  ]);
  if (!res.ok) notFound();
  const canManage = detail.ok && detail.data.permissions.canManageAccounts;
  const canPost = detail.ok && detail.data.permissions.canPost;
  const counts = countsRes.ok ? countsRes.data.counts : [];
  const d = res.data;
  const money = (minor: string) => formatMinor(minor, d.currency, locale);
  const dateFmt = new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { dateStyle: 'medium', timeZone: 'UTC' });
  const name = accountName(d.account, m.accountNames);
  // US-034: the owner of a household money account chooses who sees it; sharedWith is set only for them.
  const own = accountsRes.ok ? accountsRes.data.accounts.find((x) => x.id === d.account.id) : undefined;
  const household = detail.ok && detail.data.space.kind === 'household';
  const canShare = household && !!own?.moneyKind && Array.isArray(own.sharedWith);
  const membersRes = canShare ? await apiGet<{ members: { userId: string; email: string }[] }>(`/v1/spaces/${spaceId}/share-with`) : null;
  const others = membersRes?.ok ? membersRes.data.members : [];
  const sharedLabel = household && own?.moneyKind && !canShare ? m.moneyAccounts.sharing.sharedWithYou : null;

  return (
    <div className="dash">
      <div className="page-head">
        <Link href="/libro" className="back-link">
          {a.back}
        </Link>
        <p className="eyebrow-dark">
          {t.types[d.account.type]}
          {d.account.institution && ` · ${d.account.institution}`}
        </p>
        <h1>
          {name}
          {d.account.archived && <span className="tag">{m.moneyAccounts.archivedTag}</span>}
          {canShare && own!.visibility !== 'space' && (
            <span className="tag tag-private">{own!.visibility === 'private' ? m.moneyAccounts.privateTag : m.moneyAccounts.sharing.options.selected}</span>
          )}
        </h1>
        {sharedLabel && <p className="hint-text">{sharedLabel}</p>}
      </div>

      <section className="card wide-card balance-card" aria-labelledby="balance-title">
        <div>
          <h2 id="balance-title" className="hint-text">
            {a.balance}
          </h2>
          <p className={`num big-figure ${d.balanceMinor.startsWith('-') ? 'negative' : ''}`}>{money(d.balanceMinor)}</p>
          <p className="hint-text">
            {d.totalLines === 1 ? a.proofOne : format(a.proof, { count: String(d.totalLines) })}
            {d.account.isGroup && ` ${a.group}`}
          </p>
        </div>
        <div className="stack">
          <a className="btn btn-ghost" href={`${base}.csv?lang=${locale}`} download>
            {a.download}
          </a>
          {canManage && !d.account.isGroup && (
            <ArchiveAccountButton spaceId={spaceId} accountId={d.account.id} archived={d.account.archived} m={m.moneyAccounts} />
          )}
        </div>
      </section>

      {canShare && (
        <AccountSharing
          spaceId={spaceId}
          accountId={d.account.id}
          visibility={own!.visibility ?? 'private'}
          sharedWith={own!.sharedWith ?? []}
          members={others}
          m={m.moneyAccounts.sharing}
        />
      )}

      {d.account.moneyKind === 'cash' && !d.account.archived && (
        <div className="dash-grid" id="contar">
          {canPost && (
            <CashCountForm
              spaceId={spaceId}
              accountId={d.account.id}
              currency={d.currency}
              expectedMinor={d.balanceMinor}
              locale={locale}
              m={m.cashCount}
            />
          )}
          <section className="card wide-card" aria-labelledby="counts-title">
            <h2 id="counts-title">{m.cashCount.historyTitle}</h2>
            {counts.length === 0 ? (
              <p className="hint-text">{m.cashCount.historyEmpty}</p>
            ) : (
              <ul className="entries">
                {counts.map((c) => (
                  <li key={c.id}>
                    <span className="entry-main">
                      <span className="person-name">{dateFmt.format(new Date(`${c.date}T00:00:00Z`))}</span>
                      <span className="hint-text">
                        {format(m.cashCount.historyRow, { expected: money(c.expectedMinor), counted: money(c.countedMinor) })}
                        {c.reason && ` · ${m.cashCount.reasons[c.reason]}`}
                        {c.note && ` — ${c.note}`}
                      </span>
                    </span>
                    <span className={`num entry-amount ${c.varianceMinor.startsWith('-') ? 'negative' : ''}`}>
                      {c.varianceMinor === '0' ? '✓' : money(c.varianceMinor)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}

      <section className="card wide-card" aria-labelledby="lines-title">
        <h2 id="lines-title">{t.entriesTitle}</h2>
        {d.lines.length === 0 ? (
          <p className="hint-text">{a.empty}</p>
        ) : (
          <div className="table-scroll">
            <table className="lines-table">
              <thead>
                <tr>
                  <th scope="col">{a.date}</th>
                  <th scope="col">{a.description}</th>
                  <th scope="col" className="num-col">
                    {a.effect}
                  </th>
                  <th scope="col" className="num-col">
                    {a.running}
                  </th>
                </tr>
              </thead>
              <tbody>
                {d.lines.map((l) => (
                  <tr key={l.lineId} className={l.reversedByEntryId ? 'is-reversed' : undefined}>
                    <td className="nowrap">{dateFmt.format(new Date(`${l.date}T00:00:00Z`))}</td>
                    <td>
                      <Link href={`/libro/asientos/${l.entryId}`}>{l.description}</Link>
                      {l.reversesEntryId && <span className="tag tag-orange">{t.reversal.reversalTag}</span>}
                      {l.reversedByEntryId && <span className="tag">{t.reversal.reversedTag}</span>}
                      {l.reversalReason && (
                        <span className="hint-text block">
                          {format(t.reversal.reasonShown, { reason: t.reversal.reasons[l.reversalReason] })}
                        </span>
                      )}
                    </td>
                    <td className={`num num-col ${l.effectMinor.startsWith('-') ? 'negative' : ''}`}>
                      {l.effectMinor.startsWith('-') ? '' : '+'}
                      {money(l.effectMinor)}
                    </td>
                    <td className="num num-col">{money(l.runningBalanceMinor)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="pager">
          {cursor && (
            <Link href={`/libro/cuentas/${d.account.id}`} className="btn btn-ghost btn-small">
              {a.newest}
            </Link>
          )}
          {d.nextCursor && (
            <Link href={`/libro/cuentas/${d.account.id}?cursor=${encodeURIComponent(d.nextCursor)}`} className="btn btn-ghost btn-small">
              {a.older}
            </Link>
          )}
        </div>
      </section>
    </div>
  );
}
