import Link from 'next/link';
import { redirect } from 'next/navigation';
import { FigureLabel } from '@/components/FigureLabel';
import { GapAnswerForm } from '@/components/GapAnswerForm';
import { ProjectionPanel } from '@/components/ProjectionPanel';
import { RemoveRetirementItem } from '@/components/RemoveRetirementItem';
import { RetirementForms } from '@/components/RetirementForms';
import { format, MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import { monthName, type RetirementOverview } from '@/lib/retirement';
import { apiGet, getCurrentSession, getSpaces } from '@/lib/session.server';

/**
 * E25 / US-115 / FR-261–FR-263: contributions and fund balances with their sources, the months with nothing
 * recorded put as questions, and a projection that states its assumptions — never an entitlement.
 */
export default async function PensionPage() {
  const session = await getCurrentSession();
  if (!session) redirect('/entrar');
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.retirement;
  const spaces = await getSpaces();
  const active = spaces.find((s) => s.isActive) ?? spaces[0];
  const personal = active?.kind === 'personal' ? active : null;
  const res = personal ? await apiGet<RetirementOverview>(`/v1/spaces/${personal.id}/retirement`) : null;
  const data = res?.ok ? res.data : { contributions: [], balances: [], gaps: [] };
  const tag = locale === 'es' ? 'es-DO' : locale;
  const day = (iso: string) => new Intl.DateTimeFormat(tag, { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(`${iso}T12:00:00Z`));
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santo_Domingo' }).format(new Date());
  const source = (s: 'user_reported' | 'statement', on: string | null) => (s === 'statement' && on ? format(t.statementOn, { date: day(on) }) : t.sources[s]);

  return (
    <div className="dash">
      <div className="page-head">
        <Link href="/inicio" className="back-link">
          {t.back}
        </Link>
        <h1>{t.title}</h1>
        <p className="hint-text">{t.lead}</p>
      </div>
      {!personal ? (
        <section className="card">
          <p className="hint-text">{m.credit.personalOnly}</p>
        </section>
      ) : (
        <div className="dash-grid">
          <section className="card wide-card" aria-labelledby="gaps-title">
            <h2 id="gaps-title">{t.gaps.title}</h2>
            <p className="hint-text">{t.gaps.lead}</p>
            {data.gaps.length === 0 ? (
              <p className="hint-text">{t.gaps.none}</p>
            ) : (
              <ul className="entries">
                {data.gaps.map((g) => {
                  const answers = [...new Set(g.answers.map((a) => a.answer))];
                  return (
                    <li key={g.from} className="entry-row" data-kind={g.kind}>
                      <div className="entry-main">
                        <span className="person-name">
                          {g.months === 1
                            ? format(t.gaps.questionOne, { month: monthName(g.from, locale) })
                            : format(t.gaps.questionRange, { from: monthName(g.from, locale), to: monthName(g.to, locale), n: String(g.months) })}
                        </span>
                        {answers.length > 0 && <span className="hint-text">{format(t.gaps.yourAnswer, { answer: answers.map((a) => t.answers[a]).join(' · ') })}</span>}
                        {g.answers.find((a) => a.note) && <span className="hint-text">{g.answers.find((a) => a.note)!.note}</span>}
                        <GapAnswerForm spaceId={personal.id} from={g.from} to={g.to} t={t} />
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
          <section className="card wide-card" aria-labelledby="contributions-title">
            <h2 id="contributions-title">{t.contributions.title}</h2>
            {data.contributions.length === 0 ? (
              <p className="hint-text">{t.contributions.none}</p>
            ) : (
              <ul className="entries">
                {data.contributions.map((c) => (
                  <li key={c.id} className="entry-row">
                    <div className="entry-main">
                      <span className="person-name">{format(t.contributions.row, { month: monthName(c.period, locale), employer: c.employer })}</span>
                      {c.salaryMinor && <span className="hint-text">{format(t.contributions.salary, { amount: formatMinor(c.salaryMinor, c.currency, locale) })}</span>}
                      {c.source === 'user_reported' ? <FigureLabel label="user_recorded" m={m.figureLabels} /> : <span className="tag">{source(c.source, c.statementOn)}</span>}
                      <RemoveRetirementItem spaceId={personal.id} kind="contributions" id={c.id} label={t.contributions.remove} />
                    </div>
                    <span className="entry-amount">{formatMinor(c.amountMinor, c.currency, locale)}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section className="card" aria-labelledby="balances-title">
            <h2 id="balances-title">{t.balances.title}</h2>
            {data.balances.length === 0 ? (
              <p className="hint-text">{t.balances.none}</p>
            ) : (
              <ul className="entries">
                {data.balances.map((b) => (
                  <li key={b.id} className="entry-row">
                    <div className="entry-main">
                      <span className="person-name">{format(t.balances.row, { fund: b.fund, date: day(b.asOf) })}</span>
                      {b.source === 'user_reported' ? <FigureLabel label="user_recorded" m={m.figureLabels} /> : <span className="tag">{source(b.source, b.statementOn)}</span>}
                      <RemoveRetirementItem spaceId={personal.id} kind="balances" id={b.id} label={t.contributions.remove} />
                    </div>
                    <span className="entry-amount">{formatMinor(b.balanceMinor, b.currency, locale)}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section className="card wide-card" aria-labelledby="projection-title">
            <h2 id="projection-title">{t.projection.title}</h2>
            <p className="hint-text">{t.projection.lead}</p>
            <ProjectionPanel spaceId={personal.id} locale={locale} t={t} />
          </section>
          <section className="card wide-card" aria-labelledby="retirement-form-title">
            <h2 id="retirement-form-title" className="visually-hidden">
              {t.form.contributionTitle}
            </h2>
            <RetirementForms spaceId={personal.id} today={today} locale={locale} t={t} />
          </section>
        </div>
      )}
    </div>
  );
}
