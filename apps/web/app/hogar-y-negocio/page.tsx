import Link from 'next/link';
import { redirect } from 'next/navigation';
import { CombinedLinkForm } from '@/components/CombinedLinkForm';
import type { CombinedView, SideView } from '@/lib/combined';
import { format, MESSAGES } from '@/lib/i18n';
import { accountName, type LedgerAccount } from '@/lib/ledger';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import { apiGet, getCurrentSession } from '@/lib/session.server';

/**
 * E30 / US-128 / FR-299–FR-301, AC-30.1, AC-30.2: the household and the business seen together — three
 * figures, never merged into one, worked out now from what this person may read, moving nothing.
 */
export default async function CombinedPage() {
  const session = await getCurrentSession();
  if (!session) redirect('/entrar');
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.combined;
  const res = await apiGet<CombinedView>('/v1/me/combined');
  if (!res.ok) redirect('/inicio');
  const v = res.data;
  const money = (minor: string) => formatMinor(minor, 'DOP', locale);
  const day = (iso: string) =>
    new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
  const spaceName = (s: SideView['spaces'][0]) => s.name ?? (s.kind === 'personal' ? t.personal : '—');
  // A claim between the two sits in an account a person keeps: never one UFE moves on its own, and on the
  // business side never a money account — a loan is owed, not held in the till.
  const CONTROLLED = new Set(['receivables', 'payables', 'inventory', 'fixed_assets', 'accumulated_depreciation', 'prepaid_expenses', 'accrued_liabilities', 'deferred_income']);
  const accountsFor = async (side: SideView, business: boolean) => {
    const out: { id: string; label: string }[] = [];
    for (const s of side.spaces) {
      const r = await apiGet<{ accounts: LedgerAccount[] }>(`/v1/spaces/${s.spaceId}/accounts`);
      if (!r.ok) continue;
      const usable = r.data.accounts.filter(
        (x) =>
          !x.isGroup &&
          !x.archived &&
          (x.type === 'asset' || x.type === 'liability') &&
          !CONTROLLED.has(x.templateKey ?? '') &&
          x.moneyKind !== 'credit_card' &&
          !(business && x.moneyKind),
      );
      for (const a of usable) out.push({ id: a.id, label: `${spaceName(s)} · ${accountName(a, m.accountNames)}` });
    }
    return out;
  };
  const hasBusiness = v.business.spaces.length > 0;
  const sideCard = (key: 'household' | 'business', side: SideView) => (
    <section className="card wide-card" aria-labelledby={`${key}-title`}>
      <h2 id={`${key}-title`}>{t.sides[key]}</h2>
      <ul className="entries">
        {side.spaces.map((s) => (
          <li key={s.spaceId} className="entry-row">
            <span className="entry-main">
              <span className="person-name">{spaceName(s)}</span>
              <span className="hint-text">{format(t.sideLine, { assets: money(s.assetsMinor), liabilities: money(s.liabilitiesMinor) })}</span>
              {s.unvalued > 0 && <span className="hint-text budget-over">{format(t.unvalued, { count: String(s.unvalued) })}</span>}
            </span>
            <span className="num entry-amount">{money(s.netMinor)}</span>
          </li>
        ))}
      </ul>
      <p className="person-name">{format(t.sideTotal, { net: money(side.netMinor) })}</p>
    </section>
  );

  return (
    <div className="dash">
      <div className="page-head">
        <Link href="/inicio" className="back-link">
          {t.back}
        </Link>
        <h1>{t.title}</h1>
        <p className="hint-text">{t.lead}</p>
        <p className="hint-text">{format(t.asOf, { date: day(v.asOf) })}</p>
      </div>
      {!hasBusiness ? (
        <p className="card wide-card hint-text">{t.noBusiness}</p>
      ) : (
        <div className="dash-grid">
          <div className="stack-lg">
            {sideCard('household', v.household)}
            {sideCard('business', v.business)}
            <section className="card wide-card" aria-labelledby="elim-title">
              <h2 id="elim-title">{t.eliminationsTitle}</h2>
              {v.eliminations.items.length === 0 ? (
                <p className="hint-text">{t.noEliminations}</p>
              ) : (
                <ul className="entries">
                  {v.eliminations.items.map((e) => (
                    <li key={e.linkId} className="entry-row">
                      <span className="entry-main">
                        <span className="person-name">{e.description}</span>
                        <span className="hint-text">{format(t.eliminationLine, { household: money(e.householdMinor), business: money(e.businessMinor) })}</span>
                        {e.differenceMinor !== '0' && <span className="hint-text budget-over">{format(t.mismatch, { amount: money(e.differenceMinor) })}</span>}
                      </span>
                      <span className="num entry-amount">−{money(e.eliminatedMinor)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            {/* FR-300: the combined lines are the sum of the three above, and say so. */}
            <section className="card wide-card" aria-labelledby="combined-title">
              <h2 id="combined-title">{t.combinedTitle}</h2>
              <p className="hint-text">{format(t.combinedHow, { household: money(v.household.netMinor), business: money(v.business.netMinor) })}</p>
              <p className="hint-text">{format(t.combinedLine, { assets: money(v.combined.assetsMinor), liabilities: money(v.combined.liabilitiesMinor), eliminated: money(v.eliminations.totalMinor) })}</p>
              <p className="big-figure num">{money(v.combined.netMinor)}</p>
            </section>
            {/* US-128 / AC-30.1: money between them, read once, from the business's side. */}
            <section className="card wide-card" aria-labelledby="between-title">
              <h2 id="between-title">{format(t.betweenTitle, { from: day(v.from), to: day(v.asOf) })}</h2>
              <ul className="entries">
                {v.between.map((b) => (
                  <li key={b.businessSpaceId} className="entry-row">
                    <span className="entry-main">
                      <span className="person-name">{b.name ?? '—'}</span>
                      <span className="hint-text">{format(t.betweenLine, { putIn: money(b.putInMinor), drawn: money(b.drawnMinor) })}</span>
                    </span>
                  </li>
                ))}
              </ul>
              <p className="person-name">{BigInt(v.costToHouseholdMinor) >= 0n ? format(t.cost, { amount: money(v.costToHouseholdMinor) }) : format(t.gave, { amount: money((-BigInt(v.costToHouseholdMinor)).toString()) })}</p>
              <p className="hint-text">{t.noTransfers}</p>
            </section>
          </div>
          <div className="stack-lg">
            <CombinedLinkForm household={await accountsFor(v.household, false)} business={await accountsFor(v.business, true)} m={t} />
          </div>
        </div>
      )}
    </div>
  );
}
