import Link from 'next/link';
import { MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';

/** Where each part of the guide is done in the app. Signed out, the app asks to sign in first. */
const SECTIONS = {
  start: '/registro',
  spaces: '/espacios',
  capture: '/capturar',
  correct: '/libro',
  available: '/disponible',
  commitments: '/compromisos',
  goals: '/metas',
  household: '/hogar',
  sales: '/ventas',
  purchases: '/compras',
  inventory: '/inventario',
  payroll: '/nomina',
  bank: '/conciliacion',
  taxes: '/calendario-fiscal',
  close: '/cierre',
  accountant: '/ajustes',
  export: '/exportar',
  privacy: '/auditoria',
} as const;

/** The user guide: how UFE is used, step by step. Public, so a prospect can read it before signing up. */
export default async function HelpPage() {
  const t = MESSAGES[await getLocale()].help;
  const ids = Object.keys(SECTIONS) as (keyof typeof SECTIONS)[];
  return (
    <div className="dash help-page">
      <div className="page-head" id="arriba">
        <Link href="/" className="back-link">
          {t.back}
        </Link>
        <h1>{t.title}</h1>
        <p className="hint-text">{t.lead}</p>
        <p>
          <Link href="/ayuda/glosario" className="btn btn-ghost btn-small">
            {t.glossaryLink}
          </Link>
        </p>
      </div>
      <nav className="card wide-card" aria-labelledby="help-contents">
        <h2 id="help-contents" className="subhead">
          {t.contents}
        </h2>
        <ol className="help-contents">
          {ids.map((id) => (
            <li key={id}>
              <a href={`#${id}`}>{t.sections[id].title}</a>
            </li>
          ))}
        </ol>
      </nav>
      <div className="stack-lg">
        {ids.map((id) => {
          const s = t.sections[id];
          return (
            <section key={id} id={id} className="card wide-card stack help-section" aria-labelledby={`${id}-title`}>
              <h2 id={`${id}-title`}>{s.title}</h2>
              <p>{s.text}</p>
              <ol className="help-steps">
                {s.steps.map((step, i) => (
                  <li key={i}>{step}</li>
                ))}
              </ol>
              <p className="help-actions">
                <Link href={SECTIONS[id]}>{t.open} →</Link>
                <a href="#arriba" className="hint-text">
                  {t.top}
                </a>
              </p>
            </section>
          );
        })}
      </div>
      <p className="notice notice-info">{t.note}</p>
    </div>
  );
}
