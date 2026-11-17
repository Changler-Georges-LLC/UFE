import type { HolidayKey, SourceConfidence } from '@ufe/shared';
import Link from 'next/link';
import { format, MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import { apiGetPublic } from '@/lib/session.server';

interface HolidayView {
  observedOn: string;
  key: HolidayKey;
  originalOn: string;
  moved: boolean;
  source: { url: string; title: string; retrievedOn: string; confidence: SourceConfidence };
}

/**
 * Quick win / Ley 139-97: the year's Dominican holidays as the Ministerio de Trabajo published them —
 * the day each is observed, the day it was moved from, and where UFE read it.
 */
export default async function HolidaysPage({ searchParams }: { searchParams: Promise<{ ano?: string }> }) {
  const locale = await getLocale();
  const t = MESSAGES[locale].holidays;
  const { ano } = await searchParams;
  const thisYear = Number(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santo_Domingo', year: 'numeric' }).format(new Date()));
  const year = ano && /^\d{4}$/.test(ano) && Math.abs(Number(ano) - thisYear) <= 5 ? Number(ano) : thisYear;
  const res = await apiGetPublic<{ year: number; published: boolean; holidays: HolidayView[] }>(`/v1/holidays?year=${year}`);
  const list = res.ok ? res.data.holidays : [];
  const tag = locale === 'es' ? 'es-DO' : locale;
  const weekday = new Intl.DateTimeFormat(tag, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  const plain = new Intl.DateTimeFormat(tag, { day: 'numeric', month: 'long', timeZone: 'UTC' });
  const at = (iso: string) => new Date(`${iso}T00:00:00Z`);
  const sources = [...new Map(list.map((h) => [h.source.url, h.source])).values()];

  return (
    <div className="dash">
      <div className="page-head">
        <Link href="/inicio" className="back-link">
          {t.back}
        </Link>
        <h1>{format(t.title, { year: String(year) })}</h1>
        <p className="hint-text">{t.lead}</p>
        <p className="hint-text">
          {t.years}:{' '}
          {[year - 1, year + 1].map((y, i) => (
            <span key={y}>
              {i > 0 && ' · '}
              <Link href={`/feriados?ano=${y}`}>{y}</Link>
            </span>
          ))}
        </p>
      </div>
      {list.length === 0 ? (
        <p className="notice notice-info">{format(t.notPublished, { year: String(year) })}</p>
      ) : (
        <>
          {list.some((h) => h.source.confidence !== 'official') && (
            <p className="notice notice-error" role="note">
              {t.secondaryNote}
            </p>
          )}
          <section className="card wide-card" aria-labelledby="holidays-title">
            <h2 id="holidays-title" className="visually-hidden">
              {format(t.title, { year: String(year) })}
            </h2>
            <ul className="entries">
              {list.map((h) => (
                <li key={h.observedOn} className="entry-row">
                  <span className="entry-main">
                    <span className="person-name">{t.names[h.key]}</span>
                    <span className="hint-text">{weekday.format(at(h.observedOn))}</span>
                  </span>
                  {h.moved && <span className="tag tag-orange">{format(t.moved, { original: plain.format(at(h.originalOn)) })}</span>}
                </li>
              ))}
            </ul>
            {sources.map((s) => (
              <p key={s.url} className="hint-text">
                {t.source}:{' '}
                <a href={s.url} target="_blank" rel="noopener noreferrer">
                  {s.title}
                </a>{' '}
                · {format(t.read, { date: plain.format(at(s.retrievedOn)) })}
              </p>
            ))}
          </section>
        </>
      )}
    </div>
  );
}
