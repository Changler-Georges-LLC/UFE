import Link from 'next/link';
import { redirect } from 'next/navigation';
import { RuleFigureForm } from '@/components/RuleFigureForm';
import { format, MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import { dayFormatter, FIGURE_STANDING_CLASS, RULE_RESULT_KEYS, type RuleFigure, signedMinor } from '@/lib/rules';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

interface SpaceDetail {
  space: Omit<SpaceSummary, 'isActive'>;
  permissions: { canPost: boolean };
}

/**
 * US-103: ITBIS, TSS and ISR figures for an amount, from the rule set in force — each kept as it was
 * produced (FR-222), and labelled for what came after: out of date (AC-21.1), held back while a defect
 * is handled (FR-223), or corrected by recomputation with the difference and the reason (AC-21.2).
 */
export default async function FiguresPage() {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const t = MESSAGES[locale].figures;
  const [detail, res] = await Promise.all([apiGet<SpaceDetail>(`/v1/spaces/${spaceId}`), apiGet<{ figures: RuleFigure[] }>(`/v1/spaces/${spaceId}/rule-figures`)]);
  if (!detail.ok || !res.ok) redirect('/inicio');
  const { space, permissions } = detail.data;
  const figures = res.data.figures;
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(new Date());
  const day = dayFormatter(locale);
  const money = (minor: string) => formatMinor(minor, 'DOP', locale);
  const headline = (f: RuleFigure) => RULE_RESULT_KEYS[f.domain][0]!;
  const results = t.results as Record<string, string>;

  return (
    <div className="dash">
      <div className="page-head">
        <Link href="/inicio" className="back-link">
          {t.back}
        </Link>
        <h1>{t.title}</h1>
        <p className="hint-text">{t.lead}</p>
        <p>
          <Link href="/reglas">{t.rulesLink}</Link>
        </p>
      </div>
      <p className="notice notice-error" role="note">
        {t.estimate}
      </p>

      {permissions.canPost ? <RuleFigureForm spaceId={spaceId} today={today} locale={locale} m={t.form} domains={t.domains} /> : <p className="notice notice-info">{t.form.readOnly}</p>}

      <section className="card wide-card" aria-labelledby="figures-list-title">
        <h2 id="figures-list-title">{t.list}</h2>
        {figures.length === 0 ? (
          <p className="hint-text">{t.none}</p>
        ) : (
          <ul className="entries">
            {figures.map((f) => {
              const key = headline(f);
              return (
                <li key={f.id} className="entry-row figure-row">
                  <span className="entry-main">
                    <span className="person-name">{t.domains[f.domain]}</span>
                    <span className="hint-text">
                      {format(t.on, { amount: money(f.inputs.amountMinor), date: day(f.day) })}
                      {f.inputs.rate ? ` · ${format(t.rate, { rate: t.form.rates[f.inputs.rate].toLowerCase() })}` : ''}
                    </span>
                    <dl className="figure-results">
                      {RULE_RESULT_KEYS[f.domain].map((k) => (
                        <div key={k}>
                          <dt>{results[k] ?? k}</dt>
                          <dd className="num">{money(f.result[k] ?? '0')}</dd>
                        </div>
                      ))}
                    </dl>
                    <span className="hint-text">
                      <Link href={`/reglas/${f.ruleSet.id}`}>{format(t.rule, { title: f.ruleSet.title, n: String(f.ruleSet.version) })}</Link>
                    </span>
                    {f.standing in t.notes && <span className="figure-note">{t.notes[f.standing as keyof typeof t.notes]}</span>}
                    {f.correctedBy && (
                      <span className="figure-note">
                        {format(t.correctedTo, { date: day(f.correctedBy.at.slice(0, 10)), amount: money(f.correctedBy.result[key] ?? '0'), diff: signedMinor(f.correctedBy.difference[key] ?? '0', locale) })}{' '}
                        {format(t.why, { defect: f.correctedBy.defect })}
                      </span>
                    )}
                    {f.corrects && (
                      <span className="figure-note">
                        {format(t.correctionOf, { amount: money(f.corrects.result[key] ?? '0'), diff: signedMinor(f.corrects.difference[key] ?? '0', locale) })} {format(t.why, { defect: f.corrects.defect })}
                      </span>
                    )}
                  </span>
                  <span className="figure-tags">
                    <span className={`tag ${FIGURE_STANDING_CLASS[f.standing]}`}>{t.standing[f.standing]}</span>
                    {!f.ruleSet.signed && <span className="tag">{t.unsignedTag}</span>}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
