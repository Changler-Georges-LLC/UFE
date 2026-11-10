import Link from 'next/link';
import { redirect } from 'next/navigation';
import { NewVersion } from '@/components/ScenarioForms';
import { monthLabel } from '@/lib/fixed-assets';
import { format, MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import type { ScenarioView } from '@/lib/scenarios';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

/**
 * E29 / US-127 / FR-295, FR-296: saved scenarios — what was believed, version by version, beside the baseline
 * and, as months pass, beside what happened. A record of belief: it changes nothing and recommends nothing.
 */
export default async function ScenariosPage() {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.scenarios;
  const detail = await apiGet<{ space: Omit<SpaceSummary, 'isActive'>; permissions: { canPost: boolean } }>(`/v1/spaces/${spaceId}`);
  if (!detail.ok) redirect('/inicio');
  const { space, permissions } = detail.data;
  const res = await apiGet<{ scenarios: ScenarioView[] }>(`/v1/spaces/${spaceId}/scenarios`);
  const list = res.ok ? res.data.scenarios : [];
  const money = (minor: string) => formatMinor(minor, space.functionalCurrency, locale);
  const day = (iso: string) =>
    new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
  const kind = (k: string, label: string | null) => format(m.forecast.kinds[k as keyof typeof m.forecast.kinds] ?? k, { label: label ?? m.forecast.noLabel });

  return (
    <div className="dash">
      <div className="page-head">
        <Link href="/pronostico" className="back-link">
          {t.back}
        </Link>
        <h1>{t.title}</h1>
        <p className="hint-text">{t.lead}</p>
      </div>
      <div className="stack-lg">
        {list.length === 0 && <p className="card wide-card hint-text">{t.empty}</p>}
        {list.map((s) => (
          <section key={s.id} className="card wide-card" aria-labelledby={`sc-${s.id}`}>
            <h2 id={`sc-${s.id}`}>{s.name}</h2>
            {[...s.versions].reverse().map((v) => (
              <div key={v.version} className="stack">
                <h3>{format(t.versionTitle, { version: String(v.version), date: day(v.asOf) })}</h3>
                {v.note && <p className="hint-text">{v.note}</p>}
                <p className="hint-text">{format(t.startedFrom, { amount: money(v.startCashMinor) })}</p>
                {/* What was changed from the forecast's own inputs — the belief, stated. */}
                {v.assumptions.filter((a) => a.excluded || a.percent !== 100).length > 0 && (
                  <ul className="draft-lines">
                    {v.assumptions
                      .filter((a) => a.excluded || a.percent !== 100)
                      .map((a) => (
                        <li key={a.id} className="hint-text">
                          {a.excluded ? format(t.left, { input: kind(a.kind, a.label) }) : format(t.scaledTo, { input: kind(a.kind, a.label), percent: String(a.percent) })}
                        </li>
                      ))}
                  </ul>
                )}
                {/* FR-296: each month as believed, beside the baseline, and what happened once it has. */}
                <ul className="entries">
                  {v.comparison.map((c) => (
                    <li key={c.month} className="entry-row">
                      <span className="entry-main">
                        <span className="person-name">
                          {monthLabel(c.month, locale)} {!c.complete && c.actualMinor !== null && <span className="tag">{t.underWay}</span>}
                        </span>
                        <span className="hint-text">{format(t.row, { scenario: money(c.scenarioMinor), baseline: money(c.baselineMinor) })}</span>
                        <span className="hint-text">{c.actualMinor === null ? t.notYet : format(c.complete ? t.happened : t.soFar, { amount: money(c.actualMinor) })}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
            {permissions.canPost && <NewVersion spaceId={spaceId} scenarioId={s.id} m={t} />}
          </section>
        ))}
      </div>
    </div>
  );
}
