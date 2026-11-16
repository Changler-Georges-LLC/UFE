import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ProjectionView, TrackRecord } from '@/components/ProjectionView';
import { SaveScenario } from '@/components/ScenarioForms';
import { monthLabel } from '@/lib/fixed-assets';
import { type Forecast, withOverride } from '@/lib/forecast';
import { format, MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

const SCALES = [50, 75, 100, 125, 150];

/**
 * E29 / US-125 / FR-291–FR-294, FR-297: where the money is headed, beside its baseline, with every input
 * named, ranked, flagged when the record does not back it, and open to being left out or scaled. It
 * describes what follows from the inputs; it recommends nothing.
 */
export default async function ForecastPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.forecast;
  const detail = await apiGet<{ space: Omit<SpaceSummary, 'isActive'> }>(`/v1/spaces/${spaceId}`);
  if (!detail.ok) redirect('/inicio');
  const { space } = detail.data;
  const q = await searchParams;
  const months = typeof q.meses === 'string' && /^([1-9]|1[0-2])$/.test(q.meses) ? Number(q.meses) : 3;
  const exclude = typeof q.excluir === 'string' ? q.excluir.split(',').filter(Boolean) : [];
  const scale: Record<string, number> = {};
  for (const p of typeof q.ajustar === 'string' ? q.ajustar.split(',') : []) {
    const at = p.lastIndexOf('=');
    if (at > 0) scale[p.slice(0, at)] = Number(p.slice(at + 1));
  }
  const query = new URLSearchParams({ months: String(months) });
  if (exclude.length) query.set('exclude', exclude.join(','));
  if (Object.keys(scale).length) query.set('scale', Object.entries(scale).map(([k, v]) => `${k}=${v}`).join(','));
  const res = await apiGet<Forecast>(`/v1/spaces/${spaceId}/forecast?${query.toString()}`);
  const forecast = res.ok ? res.data : null;
  const money = (minor: string) => formatMinor(minor, space.functionalCurrency, locale);
  const label = (month: string) => monthLabel(month, locale);
  const current = { months, exclude, scale };
  const changed = exclude.length > 0 || Object.keys(scale).length > 0;

  return (
    <div className="dash">
      <div className="page-head">
        <Link href="/inicio" className="back-link">
          {t.back}
        </Link>
        <h1>{t.title}</h1>
        <p className="hint-text">{t.lead}</p>
        <p className="confirm-actions">
          {[3, 6, 12].map((n) => (
            <Link key={n} href={withOverride({ ...current, months: n }, '', {})} className={`btn btn-small ${n === months ? 'btn-primary' : 'btn-ghost'}`}>
              {n} {t.months.toLowerCase()}
            </Link>
          ))}
        </p>
      </div>
      {!forecast ? (
        <p className="notice notice-error">{t.errors.generic}</p>
      ) : (
        <div className="dash-grid">
          <div className="stack-lg">
            <section className="card wide-card" aria-labelledby="projection-title">
              <h2 id="projection-title">{t.title}</h2>
              <p className="hint-text">{format(t.current, { amount: money(forecast.currentCashMinor) })}</p>
              {/* FR-298: withdrawn, not disclaimed — said once, plainly, and only the baseline is drawn. */}
              {forecast.baseline && forecast.evaluation.verdict === 'withdrawn' && forecast.evaluation.reason && <p className="notice notice-info">{t.withdrawn[forecast.evaluation.reason]}</p>}
              {forecast.evaluation.verdict === 'beats_baseline' && <p className="hint-text">{t.beats}</p>}
              <ProjectionView forecast={forecast} currency={space.functionalCurrency} locale={locale} monthLabel={label} m={t} />
              {changed && (
                <Link href={`/pronostico?meses=${months}`} className="btn btn-ghost btn-small">
                  {t.reset}
                </Link>
              )}
            </section>
          </div>
          {/* US-127: the inputs as set here, saved as the person's own scenario — whether or not the forecast is shown. */}
          {forecast.baseline && (
            <div className="stack">
              <SaveScenario spaceId={spaceId} months={months} exclude={exclude} scale={scale} m={m.scenarios} />
              <Link href="/escenarios" className="btn btn-ghost btn-small">
                {m.scenarios.link}
              </Link>
            </div>
          )}
          {forecast.baseline && (
            <section className="card wide-card" aria-labelledby="track-title">
              <h2 id="track-title">{t.trackTitle}</h2>
              <p className="hint-text">{t.trackLead}</p>
              <TrackRecord evaluation={forecast.evaluation} currency={space.functionalCurrency} locale={locale} monthLabel={label} m={t} />
            </section>
          )}
          {forecast.projection && (
            <section className="card wide-card" aria-labelledby="assumptions-title">
              <h2 id="assumptions-title">{t.assumptionsTitle}</h2>
              <p className="hint-text">{t.assumptionsLead}</p>
              <ul className="entries">
                {forecast.assumptions.map((a) => (
                  <li key={a.id} className="entry-row">
                    <span className="entry-main stack">
                      <span className="person-name">
                        {format(t.kinds[a.kind], { label: a.label ?? t.noLabel })}
                        {a.label && a.kind === 'expected_income' && ` · ${a.label}`}
                      </span>
                      <span className="hint-text">
                        {format(t.rank, { rank: String(a.rank), share: String(a.sharePercent) })} · {format(t.total, { amount: money(a.totalMinor) })}
                      </span>
                      {/* FR-294, AC-29.4: what the record does not back, said beside the input itself. */}
                      {a.flags.map((f) => (
                        <span key={f} className="hint-text budget-over">
                          {t.flags[f]}
                        </span>
                      ))}
                      <span className="hint-text">
                        {Object.entries(a.basis)
                          .filter(([k]) => k in t.basis)
                          .map(([k, v]) => format(t.basis[k as keyof typeof t.basis], { value: k === 'monthlyAverageMinor' ? money(String(v)) : String(v) }))
                          .join(' · ')}
                      </span>
                      {a.override.excluded && <span className="tag">{t.excluded}</span>}
                      {!a.override.excluded && a.override.percent !== 100 && <span className="tag">{format(t.scaled, { percent: String(a.override.percent) })}</span>}
                      <span className="confirm-actions">
                        {a.override.excluded ? (
                          <Link href={withOverride(current, a.id, { exclude: false })} className="btn btn-ghost btn-small">
                            {t.include}
                          </Link>
                        ) : (
                          <Link href={withOverride(current, a.id, { exclude: true })} className="btn btn-ghost btn-small">
                            {t.exclude}
                          </Link>
                        )}
                        {SCALES.filter((p) => p !== (a.override.excluded ? -1 : a.override.percent)).map((p) => (
                          <Link key={p} href={withOverride(current, a.id, { percent: p })} className="btn btn-ghost btn-small">
                            {format(t.scaleTo, { percent: String(p) })}
                          </Link>
                        ))}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
