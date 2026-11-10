import Link from 'next/link';
import { redirect } from 'next/navigation';
import { AssignClass, ClassForm, MethodForm } from '@/components/ValuationForms';
import { format, MESSAGES } from '@/lib/i18n';
import type { StockView } from '@/lib/inventory';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';
import type { ClassView } from '@/lib/valuation';

interface SpaceDetail {
  space: Omit<SpaceSummary, 'isActive'>;
  permissions: { canPost: boolean };
}

/**
 * E28 / US-122 / FR-281–FR-283, AC-28.1: each class of items with its method — decided on a date, with a
 * named reviewer — what each method would make of its stock, and every change with the effect it posted.
 */
export default async function ValuationPage() {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.valuation;
  const detail = await apiGet<SpaceDetail>(`/v1/spaces/${spaceId}`);
  if (!detail.ok || detail.data.space.kind !== 'business') redirect('/inicio');
  const { space, permissions } = detail.data;
  const [valuationRes, stockRes] = await Promise.all([apiGet<{ classes: ClassView[] }>(`/v1/spaces/${spaceId}/valuation`), apiGet<StockView>(`/v1/spaces/${spaceId}/items`)]);
  if (!valuationRes.ok) redirect('/inicio');
  const classes = valuationRes.data.classes;
  const named = classes.filter((c): c is ClassView & { id: string; name: string } => c.id !== null && c.name !== null);
  const tracked = stockRes.ok ? stockRes.data.items.filter((i) => i.kind === 'tracked' && !i.archived) : [];
  const money = (minor: string) => formatMinor(minor, space.functionalCurrency, locale);
  const signed = (minor: string) => (minor.startsWith('-') ? money(minor) : `+${money(minor)}`);
  const day = (iso: string) =>
    new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));

  return (
    <div className="dash">
      <div className="page-head">
        <Link href="/inventario" className="back-link">
          {t.back}
        </Link>
        <h1>{t.title}</h1>
        <p className="hint-text">{t.lead}</p>
      </div>
      <div className="dash-grid">
        <div className="stack-lg">
          {classes.map((c) => (
            <section key={c.id ?? 'none'} className="card wide-card" aria-labelledby={`class-${c.id ?? 'none'}`}>
              <h2 id={`class-${c.id ?? 'none'}`}>{c.name ?? t.noClass}</h2>
              <p className="hint-text">{c.itemCount === 1 ? t.itemsOne : format(t.items, { count: String(c.itemCount) })}</p>
              <p>
                {c.current
                  ? format(t.current, { version: String(c.current.version), method: t.methods[c.method], date: day(c.current.decidedOn), reviewer: c.current.reviewerName })
                  : format(t.default, { method: t.methods[c.method] })}
              </p>
              {/* AC-28.1: the value with its method and the date of its costs. */}
              <p className="hint-text">
                {format(t.book, { amount: money(c.bookMinor) })} · {c.costsAsOf ? format(t.costsAsOf, { date: day(c.costsAsOf) }) : t.noCosts}
              </p>
              <h3>{t.consequenceTitle}</h3>
              <ul className="draft-lines">
                {c.consequences.map((q) => (
                  <li key={q.method} className="hint-text">
                    {format(t.consequence, { method: t.methods[q.method], value: money(q.valueMinor) })} — {q.effectMinor === '0' ? t.noEffect : format(t.effect, { effect: signed(q.effectMinor) })}
                  </li>
                ))}
              </ul>
              {c.history.length > 0 && (
                <>
                  <h3>{t.historyTitle}</h3>
                  <ul className="entries">
                    {[...c.history].reverse().map((h) => (
                      <li key={h.version} className="entry-row">
                        <span className="entry-main">
                          <span className="person-name">{format(t.historyRow, { version: String(h.version), method: t.methods[h.method], date: day(h.decidedOn), reviewer: h.reviewerName })}</span>
                          <span className="hint-text">{h.effectMinor === '0' ? t.noEffectRow : format(t.effectRow, { effect: signed(h.effectMinor) })}</span>
                          {h.reason && <span className="hint-text">{format(t.reason, { reason: h.reason })}</span>}
                          {h.entryId && <Link href={`/libro/asientos/${h.entryId}`}>{t.entry}</Link>}
                        </span>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </section>
          ))}
        </div>
        {permissions.canPost && (
          <div className="stack-lg">
            <MethodForm spaceId={spaceId} classes={classes} currency={space.functionalCurrency} locale={locale} m={t} />
            <section className="card wide-card stack" aria-labelledby="classes-title">
              <h2 id="classes-title">{t.classForm.title}</h2>
              <ClassForm spaceId={spaceId} m={t} />
              {named.length > 0 &&
                tracked.map((i) => <AssignClass key={i.id} spaceId={spaceId} item={{ id: i.id, name: i.name, classId: i.classId ?? null }} classes={named.map((c) => ({ id: c.id, name: c.name }))} m={t} />)}
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
