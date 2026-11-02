import Link from 'next/link';
import { ArchiveAccountButton } from '@/components/ArchiveAccountButton';
import { notFound, redirect } from 'next/navigation';
import { format, MESSAGES } from '@/lib/i18n';
import { accountName, type AccountType, type ReversalReason } from '@/lib/ledger';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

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
    archived: boolean;
  };
  currency: string;
  balanceMinor: string;
  totalLines: number;
  lines: DrillLine[];
  nextCursor: string | null;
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
  const [res, detail] = await Promise.all([
    apiGet<DrillDown>(`${base}?limit=50${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`),
    apiGet<{ space: SpaceSummary; permissions: { canManageAccounts: boolean } }>(`/v1/spaces/${spaceId}`),
  ]);
  if (!res.ok) notFound();
  const canManage = detail.ok && detail.data.permissions.canManageAccounts;
  const d = res.data;
  const money = (minor: string) => formatMinor(minor, d.currency, locale);
  const dateFmt = new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { dateStyle: 'medium', timeZone: 'UTC' });
  const name = accountName(d.account, m.accountNames);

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
        </h1>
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
                      {l.description}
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
