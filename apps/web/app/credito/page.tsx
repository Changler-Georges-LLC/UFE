import Link from 'next/link';
import { redirect } from 'next/navigation';
import { CreditRecordForm } from '@/components/CreditRecordForm';
import { FigureLabel } from '@/components/FigureLabel';
import { RemoveCreditRecord } from '@/components/RemoveCreditRecord';
import { Treatment } from '@/components/Treatment';
import type { CreditRecord } from '@/lib/credit';
import type { Guidance } from '@/lib/guidance';
import { format, MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import { apiGet, getCurrentSession, getSpaces } from '@/lib/session.server';

/**
 * E25 / US-112 / FR-253, FR-254, FR-257: what a credit report says, recorded by the person and labelled
 * as theirs, beside an explanation of its parts — with no score, no verdict and no lender suggested.
 */
export default async function CreditPage() {
  const session = await getCurrentSession();
  if (!session) redirect('/entrar');
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.credit;
  const spaces = await getSpaces();
  const active = spaces.find((s) => s.isActive) ?? spaces[0];
  const personal = active?.kind === 'personal' ? active : null;
  const [records, guides] = await Promise.all([
    personal ? apiGet<{ records: CreditRecord[] }>(`/v1/spaces/${personal.id}/credit`) : Promise.resolve(null),
    apiGet<{ guidance: Guidance[] }>('/v1/guidance'),
  ]);
  const guide = guides.ok ? guides.data.guidance.find((g) => g.category === 'credit') : undefined;
  const tag = locale === 'es' ? 'es-DO' : locale;
  const day = (iso: string) => new Intl.DateTimeFormat(tag, { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(`${iso}T12:00:00Z`));
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santo_Domingo' }).format(new Date());
  const list = records?.ok ? records.data.records : [];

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
        <section className="card" aria-labelledby="learn-title">
          <Treatment kind="education" label={t.learn.treatment} />
          <h2 id="learn-title">{t.learn.title}</h2>
          <p>{t.learn.intro}</p>
          <ul>
            {Object.values(t.learn.terms).map((term) => (
              <li key={term}>{term}</li>
            ))}
          </ul>
          <p className="hint-text">{t.learn.noScore}</p>
          {guide ? (
            <p>
              <Link href={`/guias/${guide.slug}`}>{t.learn.guide}</Link>
            </p>
          ) : (
            <p className="hint-text">{t.learn.guideMissing}</p>
          )}
        </section>
        {!personal ? (
          <section className="card">
            <p className="hint-text">{t.personalOnly}</p>
          </section>
        ) : (
          <>
            <section className="card wide-card" aria-labelledby="records-title">
              <h2 id="records-title">{t.records.title}</h2>
              {list.length === 0 ? (
                <p className="hint-text">{t.records.none}</p>
              ) : (
                <ul className="entries">
                  {list.map((r) => (
                    <li key={r.id} className="entry-row">
                      <div className="entry-main">
                        <span className="person-name">
                          {format(t.records.from, { bureau: r.bureau === 'other' ? (r.bureauName ?? '') : t.bureaus[r.bureau], date: day(r.reportDate) })}
                        </span>
                        <FigureLabel label="user_recorded" m={m.figureLabels} />
                        {r.items.length === 0 ? (
                          <span className="hint-text">{t.records.noItems}</span>
                        ) : (
                          <ul className="credit-items">
                            {r.items.map((it, i) => (
                              <li key={i}>
                                <strong>{it.lender}</strong> · {t.kinds[it.kind]} · {t.statuses[it.status]}
                                {[
                                  it.balanceMinor !== null ? format(t.records.balance, { amount: formatMinor(it.balanceMinor, it.currency, locale) }) : null,
                                  it.limitMinor !== null ? format(t.records.limit, { amount: formatMinor(it.limitMinor, it.currency, locale) }) : null,
                                  it.daysLate ? format(t.records.daysLate, { n: String(it.daysLate) }) : null,
                                ]
                                  .filter(Boolean)
                                  .map((x) => ` · ${x}`)
                                  .join('')}
                              </li>
                            ))}
                          </ul>
                        )}
                        {r.note && <span className="hint-text">{format(t.records.note, { note: r.note })}</span>}
                        <span className="hint-text">{format(t.records.keptUntil, { date: day(r.retainUntil) })}</span>
                        <RemoveCreditRecord spaceId={personal.id} id={r.id} t={t.records} />
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <section className="card wide-card" aria-labelledby="record-form-title">
              <h2 id="record-form-title">{t.form.title}</h2>
              <CreditRecordForm spaceId={personal.id} today={today} locale={locale} t={t} />
            </section>
          </>
        )}
      </div>
    </div>
  );
}
