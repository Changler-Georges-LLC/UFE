import { formatTaxId } from '@ufe/shared';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ConfirmTaxProfile, TaxQuestionnaire } from '@/components/TaxProfileForms';
import { format, type Messages, MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import { figureText } from '@/lib/rules';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';
import type { TaxDeterminationView, TaxProfileSummary, TaxProfileView } from '@/lib/tax-profile';

interface SpaceDetail {
  space: Omit<SpaceSummary, 'isActive'>;
  permissions: { canPost: boolean };
}

/**
 * E16 / US-085: a business's tax category — what the taxpayer says the DGII registered, matched to the
 * rule rows that explain it, and confirmed by them from a date. Never inferred from activity (FR-174).
 */
export default async function TaxProfilePage() {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const all = MESSAGES[locale];
  const t = all.taxProfile;
  const detail = await apiGet<SpaceDetail>(`/v1/spaces/${spaceId}`);
  if (!detail.ok) redirect('/inicio');
  const { space, permissions } = detail.data;
  const head = (
    <div className="page-head">
      <Link href="/inicio" className="back-link">
        {t.back}
      </Link>
      <h1>{t.title}</h1>
      <p className="hint-text">{t.lead}</p>
    </div>
  );
  if (space.kind !== 'business') {
    return (
      <div className="dash">
        {head}
        <p className="notice notice-info">{t.businessOnly}</p>
      </div>
    );
  }
  const res = await apiGet<{ tax: TaxProfileSummary }>(`/v1/spaces/${spaceId}/tax-profile`);
  if (!res.ok) redirect('/inicio');
  const { readiness, current, history, latest } = res.data.tax;
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(new Date());
  const tag = locale === 'es' ? 'es-DO' : locale;
  const day = (iso: string) => new Intl.DateTimeFormat(tag, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
  const upcoming = history.filter((p) => p.effectiveFrom > today);
  const earlier = history.filter((p) => p.effectiveFrom <= today && p.id !== current?.id);

  return (
    <div className="dash">
      {head}
      {latest && !latest.ruleSet.signed && (
        <p className="notice notice-error" role="note">
          {t.unsigned}
        </p>
      )}
      {/* US-086: until a profile is confirmed, nothing that depends on it is calculated. */}
      {readiness.status !== 'ready' && (
        <p className="notice notice-info" role="note">
          {t.readiness[readiness.status]}
        </p>
      )}
      <div className="dash-grid">
        <div className="stack-lg">
          <section className="card wide-card" aria-labelledby="profile-title">
            <h2 id="profile-title">{t.current}</h2>
            {current ? <ProfileFields p={current} t={t} day={day} /> : <p className="hint-text">{t.none}</p>}
            {upcoming.map((p) => (
              <p key={p.id} className="notice notice-info">
                {format(t.pending, { date: day(p.effectiveFrom) })}: {t.categories[p.category]}
              </p>
            ))}
            {earlier.length > 0 && (
              <>
                <h3 className="subhead">{t.history}</h3>
                <ul className="entries">
                  {earlier.map((p) => (
                    <li key={p.id} className="entry-row">
                      <span className="entry-main">
                        <span className="hint-text">{format(t.historyLine, { category: t.categories[p.category], date: day(p.effectiveFrom) })}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </section>

          {latest && (
            <section className="card wide-card" aria-labelledby="latest-title">
              <h2 id="latest-title">{t.latest}</h2>
              <Determination d={latest} t={t} rules={all.rules} locale={locale} />
              {latest.outcome === 'determined' && permissions.canPost && (
                <ConfirmTaxProfile spaceId={spaceId} determinationId={latest.id} taxId={current ? formatTaxId(current.taxId) : ''} today={today} m={t} />
              )}
            </section>
          )}
        </div>
        {permissions.canPost && (
          <div className="stack-lg side-stack">
            <TaxQuestionnaire spaceId={spaceId} m={t} />
          </div>
        )}
      </div>
    </div>
  );
}

function ProfileFields({ p, t, day }: { p: TaxProfileView; t: Messages['taxProfile']; day: (iso: string) => string }) {
  const rows: [keyof Messages['taxProfile']['fields'], string][] = [
    ['category', t.categories[p.category]],
    ['itbisRegistered', t.itbis[String(p.itbisRegistered) as 'true' | 'false']],
    ['taxId', formatTaxId(p.taxId)],
    ...(p.activity ? ([['activity', p.activity]] as [keyof Messages['taxProfile']['fields'], string][]) : []),
    ['effectiveFrom', day(p.effectiveFrom)],
  ];
  return (
    <dl className="stack">
      {rows.map(([field, value]) => (
        <div key={field}>
          <dt className="hint-text">{t.fields[field]}</dt>
          <dd>
            {value} {p.fieldSources[field] && <span className="tag">{t.sources[p.fieldSources[field]]}</span>}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** FR-175: the result, then why — each answer and the rule row it was matched to, with that row's sources. */
function Determination({ d, t, rules, locale }: { d: TaxDeterminationView; t: Messages['taxProfile']; rules: Messages['rules']; locale: Parameters<typeof figureText>[3] }) {
  const question = (q: TaxDeterminationView['steps'][number]['question']) => t.questions[q].label;
  return (
    <div className="stack">
      {d.outcome === 'determined' && d.category ? (
        <p className="person-name">{format(t.determined, { category: t.categories[d.category] })}</p>
      ) : (
        <div className="notice notice-error" role="note">
          <p className="person-name">{t.indeterminate}</p>
          {d.unresolved && <p>{format(t.unresolved[d.unresolved.reason], { question: question(d.unresolved.question) })}</p>}
          <p>{t.channel}</p>
        </div>
      )}
      <h3 className="subhead">{t.why}</h3>
      <ol className="tax-steps">
        {d.steps.map((s) => (
          <li key={s.question} className="stack">
            <span className="hint-text">{question(s.question)}</span>
            <span className="person-name">{(t.questions[s.question].options as Record<string, string>)[s.answer] ?? s.answer}</span>
            {s.rule ? (
              <>
                <span>{format(t.ruleLine, { row: (rules.facts as Record<string, string>)[s.rule.row] ?? s.rule.row, meaning: figureText(s.rule.row, s.rule.value, rules, locale) })}</span>
                {s.rule.sources.map((src, i) => (
                  <span key={i} className="hint-text">
                    {src.url ? (
                      <a href={src.url} target="_blank" rel="noreferrer">
                        {format(t.source, { authority: src.authority, document: src.documentRef })}
                      </a>
                    ) : (
                      format(t.source, { authority: src.authority, document: src.documentRef })
                    )}{' '}
                    <span className={`tag ${src.confidence === 'official' ? 'tag-green' : 'tag-orange'}`}>{t.confidence[src.confidence]}</span>
                  </span>
                ))}
              </>
            ) : (
              <span className="hint-text">{t.noRule}</span>
            )}
          </li>
        ))}
      </ol>
      <p className="hint-text">
        {format(t.ruleSet, { title: d.ruleSet.title, version: String(d.ruleSet.version) })} <Link href={`/reglas/${d.ruleSet.id}`}>{rules.open}</Link>
      </p>
    </div>
  );
}
