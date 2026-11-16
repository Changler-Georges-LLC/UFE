import Link from 'next/link';
import { Treatment } from '@/components/Treatment';
import { notFound } from 'next/navigation';
import { format, MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import type { Guidance } from '@/lib/guidance';
import { apiGetPublic } from '@/lib/session.server';

/**
 * US-081 / FR-166, AC-15.2: one guide — the institution, the documents, the steps, who it is for, what it
 * does not cover, where it comes from, who reviewed it and when. Past its review date it is shown
 * degraded, with why, and never as if it were current.
 */
export default async function GuidePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  if (!/^[a-z0-9-]{3,60}$/.test(slug)) notFound();
  const locale = await getLocale();
  const t = MESSAGES[locale].guidance;
  const res = await apiGetPublic<{ guidance: Guidance }>(`/v1/guidance/${slug}`);
  if (!res.ok) notFound();
  const g = res.data.guidance;
  const tag = locale === 'es' ? 'es-DO' : locale;
  const day = (iso: string) => new Intl.DateTimeFormat(tag, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));

  return (
    <div className={`dash ${g.stale ? 'guide-stale' : ''}`}>
      <div className="page-head">
        <Link href="/guias" className="back-link">
          {t.backToList}
        </Link>
        <h1>{g.title}</h1>
        <Treatment kind="education" label={t.education} />
        {g.stale && (
          <p className="notice notice-error" role="alert">
            {format(t.stale, { date: day(g.reviewDue!) })}
          </p>
        )}
        <p>{g.summary}</p>
      </div>
      <div className="dash-grid">
        <div className="stack-lg">
          <section className="card wide-card" aria-labelledby="steps-title">
            <h2 id="steps-title">{t.steps}</h2>
            <ol className="stack guide-steps">
              {g.steps.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ol>
          </section>
          <section className="card wide-card" aria-labelledby="docs-title">
            <h2 id="docs-title">{t.documents}</h2>
            <ul className="stack">
              {g.documents.map((d) => (
                <li key={d}>{d}</li>
              ))}
            </ul>
          </section>
        </div>
        <div className="stack-lg">
          <section className="card wide-card" aria-labelledby="about-title">
            <h2 id="about-title">{t.about}</h2>
            <p>
              <strong>{t.institution}:</strong>{' '}
              {g.institution.url ? (
                <a href={g.institution.url} target="_blank" rel="noopener noreferrer">
                  {g.institution.name}
                </a>
              ) : (
                g.institution.name
              )}
            </p>
            <p>
              <strong>{t.forWhom}:</strong> {g.audiences.map((a) => t.audiences[a]).join(', ')}
            </p>
            <p>
              <strong>{t.limitations}:</strong> {g.limitations}
            </p>
            <p>
              <strong>{t.sources}:</strong>{' '}
              {g.sources.map((s, i) => (
                <span key={s.url + i}>
                  {i > 0 && ' · '}
                  <a href={s.url} target="_blank" rel="noopener noreferrer">
                    {s.title}
                  </a>
                </span>
              ))}
            </p>
            {g.reviewer && g.verifiedOn && g.reviewDue && (
              <p className="hint-text">
                {format(t.reviewed, { name: g.reviewer.name, role: g.reviewer.role ? ` (${g.reviewer.role})` : '', date: day(g.verifiedOn), due: day(g.reviewDue) })}
              </p>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
