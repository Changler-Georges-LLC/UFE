import Link from 'next/link';
import { getMessages } from '@/lib/locale.server';

export default async function HomePage() {
  const { m } = await getMessages();
  return (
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
    </section>
  );
}
