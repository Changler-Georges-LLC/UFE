import Link from 'next/link';
import { downloads } from '@/lib/downloads.server';
import { getMessages } from '@/lib/locale.server';

const SPACES = ['personal', 'household', 'business'] as const;
const FEATURES = ['ledger', 'available', 'obligations', 'business', 'bank', 'taxes', 'close', 'accountant'] as const;
const PRINCIPLES = ['confirm', 'erase', 'export', 'advice'] as const;

/**
 * The introduction a prospect sees first: who UFE is for, what it does today, what it never does, where
 * to use it, and where to learn. Only what is built is described; what waits on a contract says so.
 */
export default async function HomePage() {
  const { m } = await getMessages();
  const t = m.intro;
  const d = downloads();
  const apps: { key: keyof typeof t.downloads; href: string | null; external: boolean }[] = [
    { key: 'web', href: '/entrar', external: false },
    { key: 'mac', href: d.mac, external: true },
    { key: 'windows', href: d.windows, external: true },
    { key: 'iphone', href: d.appStore, external: true },
    { key: 'android', href: d.googlePlay, external: true },
  ];
  return (
    <div className="landing">
      <section className="hero" aria-labelledby="hero-title">
        <svg className="hero-rings" viewBox="0 0 560 560" aria-hidden="true">
          <circle cx="280" cy="280" r="270" fill="none" stroke="#135A50" />
          <circle cx="280" cy="280" r="215" fill="none" stroke="#135A50" />
          <circle cx="280" cy="280" r="160" fill="none" stroke="#135A50" />
          <circle cx="280" cy="280" r="105" fill="none" stroke="#F4A340" />
        </svg>
        <p className="eyebrow">{m.home.eyebrow}</p>
        <h1 id="hero-title">{m.home.title}</h1>
        <p className="lead">{m.home.lead}</p>
        <div className="hero-actions">
          <Link href="/registro" className="btn btn-accent">
            {m.home.cta}
          </Link>
          <Link href="/entrar" className="btn btn-on-dark">
            {m.home.signIn}
          </Link>
        </div>
        <p className="hero-note">
          {t.trial} <a href="#espacios">{t.how}</a>
        </p>
      </section>

      <section id="espacios" className="landing-section" aria-labelledby="spaces-title">
        <h2 id="spaces-title">{t.forWhoTitle}</h2>
        <p className="landing-lead">{t.forWhoLead}</p>
        <div className="landing-grid landing-grid-3">
          {SPACES.map((s) => (
            <article key={s} className="landing-card">
              <h3>{t.spaces[s].title}</h3>
              <p>{t.spaces[s].text}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="landing-section" aria-labelledby="features-title">
        <h2 id="features-title">{t.featuresTitle}</h2>
        <div className="landing-grid">
          {FEATURES.map((f) => (
            <article key={f} className="landing-card">
              <h3>{t.features[f].title}</h3>
              <p>{t.features[f].text}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="landing-section landing-deep" aria-labelledby="principles-title">
        <h2 id="principles-title">{t.principlesTitle}</h2>
        <ul className="landing-principles">
          {PRINCIPLES.map((p) => (
            <li key={p}>{t.principles[p]}</li>
          ))}
        </ul>
      </section>

      <section id="descargas" className="landing-section" aria-labelledby="download-title">
        <h2 id="download-title">{t.downloadTitle}</h2>
        <p className="landing-lead">{t.downloadLead}</p>
        <div className="landing-grid">
          {apps.map((a) => {
            const item = t.downloads[a.key];
            // The phones always have the browser route; a store button appears only once the listing exists.
            const browserOnly = (a.key === 'iphone' || a.key === 'android') && !a.href;
            return (
              <article key={a.key} className="landing-card download-card">
                <h3>
                  {item.title} {!a.href && !browserOnly && <span className="tag tag-orange">{t.soon}</span>}
                </h3>
                <p>{item.text}</p>
                {a.href ? (
                  a.external ? (
                    <a href={a.href} className="btn btn-primary btn-small" rel="noopener">
                      {item.action}
                    </a>
                  ) : (
                    <Link href={a.href} className="btn btn-primary btn-small">
                      {item.action}
                    </Link>
                  )
                ) : browserOnly ? (
                  <p className="hint-text">
                    {item.action} · <span className="tag tag-orange">{t.soon}</span>
                  </p>
                ) : null}
              </article>
            );
          })}
        </div>
      </section>

      <section className="landing-section" aria-labelledby="learn-title">
        <h2 id="learn-title">{t.learnTitle}</h2>
        <p className="landing-lead">{t.learnText}</p>
        <div className="hero-actions">
          <Link href="/ayuda" className="btn btn-primary">
            {t.guide}
          </Link>
          <Link href="/ayuda/glosario" className="btn btn-ghost">
            {t.glossary}
          </Link>
        </div>
      </section>

      <section className="landing-section landing-final" aria-labelledby="final-title">
        <h2 id="final-title">{t.finalTitle}</h2>
        <p className="landing-lead">{t.finalText}</p>
        <Link href="/registro" className="btn btn-accent">
          {m.home.cta}
        </Link>
      </section>
    </div>
  );
}
