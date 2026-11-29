import Link from 'next/link';
import { redirect } from 'next/navigation';
import { FeedbackForm } from '@/components/FeedbackForm';
import type { FeedbackView } from '@/lib/feedback';
import { format, MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import { apiGet, getCurrentSession } from '@/lib/session.server';

/** Feedback to the team: a problem, an idea, a question or praise — and what the person has already sent. */
export default async function FeedbackPage({ searchParams }: { searchParams: Promise<{ desde?: string }> }) {
  const session = await getCurrentSession();
  if (!session) redirect('/entrar');
  const locale = await getLocale();
  const t = MESSAGES[locale].feedback;
  const from = (await searchParams).desde;
  // Only a path of this site is kept: never a query string, which could carry something private.
  const page = from && from.startsWith('/') && !from.startsWith('//') ? from.split(/[?#]/)[0]!.slice(0, 200) : null;
  const res = await apiGet<{ feedback: FeedbackView[] }>('/v1/me/feedback');
  const sent = res.ok ? res.data.feedback : [];
  const when = (iso: string) => new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));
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
        <div className="stack-lg">
          <FeedbackForm page={page} locale={locale} m={t} />
        </div>
        <section className="card stack side-stack" aria-labelledby="feedback-history">
          <h2 id="feedback-history" className="subhead">
            {t.historyTitle}
          </h2>
          {sent.length === 0 && <p className="hint-text">{t.none}</p>}
          <ul className="entries">
            {sent.map((f) => (
              <li key={f.id} className="entry-row">
                <span className="entry-main">
                  <span className="person-name">{t.categories[f.category]}</span>
                  <span className="feedback-message">{f.message}</span>
                  <span className="hint-text">
                    {when(f.createdAt)}
                    {f.page && ` · ${format(t.from, { page: f.page })}`} · {f.contactAllowed ? t.contactYes : t.contactNo}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}
