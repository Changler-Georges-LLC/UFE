import Link from 'next/link';
import { Treatment } from '@/components/Treatment';
import { MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import { GUIDANCE_CATEGORIES, type Guidance } from '@/lib/guidance';
import { apiGetPublic } from '@/lib/session.server';

/** US-081 / FR-165: Dominican processes explained — education, never advice — grouped by what they are about. */
export default async function GuidesPage() {
  const m = MESSAGES[await getLocale()];
  const t = m.guidance;
  const res = await apiGetPublic<{ guidance: Guidance[] }>('/v1/guidance');
  const guides = res.ok ? res.data.guidance : [];
  return (
    <div className="dash">
      <div className="page-head">
        <Link href="/inicio" className="back-link">
          {t.back}
        </Link>
        <h1>{t.title}</h1>
        <p className="hint-text">{t.lead}</p>
        <Treatment kind="education" label={t.education} />
      </div>
      {guides.length === 0 ? (
        <p className="notice notice-info">{t.none}</p>
      ) : (
        <div className="stack-lg">
          {GUIDANCE_CATEGORIES.filter((c) => guides.some((g) => g.category === c)).map((c) => (
            <section key={c} className="card wide-card" aria-labelledby={`cat-${c}`}>
              <h2 id={`cat-${c}`}>{t.categories[c]}</h2>
              <ul className="entries">
                {guides
                  .filter((g) => g.category === c)
                  .map((g) => (
                    <li key={g.id} className={`entry-row ${g.stale ? 'guide-stale' : ''}`}>
                      <span className="entry-main">
                        <Link href={`/guias/${g.slug}`} className="person-name">
                          {g.title}
                        </Link>
                        <span className="hint-text">
                          {g.institution.name}
                          {g.stale && ` · ${t.staleTag}`}
                        </span>
                      </span>
                    </li>
                  ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
