import Link from 'next/link';
import { GlossaryList, type GlossaryTerm } from '@/components/GlossaryList';
import { MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';

/** The glossary: accounting, Dominican tax and UFE terms in plain words — education, never advice. */
export default async function GlossaryPage() {
  const locale = await getLocale();
  const t = MESSAGES[locale].glossary;
  const collator = new Intl.Collator(locale === 'es' ? 'es-DO' : locale, { sensitivity: 'base' });
  const terms: GlossaryTerm[] = Object.entries(t.terms)
    .map(([id, v]) => ({ id, term: v.term, group: v.group as GlossaryTerm['group'], definition: v.definition, inUfe: 'inUfe' in v ? (v.inUfe as string) : null }))
    .sort((a, b) => collator.compare(a.term, b.term));
  return (
    <div className="dash help-page">
      <div className="page-head">
        <Link href="/ayuda" className="back-link">
          {t.back}
        </Link>
        <h1>{t.title}</h1>
        <p className="hint-text">{t.lead}</p>
      </div>
      <GlossaryList terms={terms} locale={locale} m={{ search: t.search, none: t.none, inUfe: t.inUfe, count: t.count, groups: t.groups }} />
      <p className="notice notice-info">{t.note}</p>
    </div>
  );
}
