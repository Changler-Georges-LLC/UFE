import Link from 'next/link';
import { redirect } from 'next/navigation';
import { LanguageSwitcher } from '@/components/LanguageSwitcher';
import { LogoMark } from '@/components/Logo';
import { SignInForm } from '@/components/SignInForm';
import { getMessages } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import { safeNext } from '@/lib/redirect';
import { getCurrentSession } from '@/lib/session.server';

/**
 * Sign in, "Claridad": the promise on one side — with an example of the figure UFE is built around,
 * marked as an example — and a calm form on the other. On a phone the form comes first.
 */
export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const next = safeNext((await searchParams).next);
  if (await getCurrentSession()) redirect(next);
  const { locale, m } = await getMessages();
  const t = m.authSplit;
  const money = (minor: string) => formatMinor(minor, 'DOP', locale);
  return (
    <div className="auth-split">
      <section className="auth-promise on-deep" aria-labelledby="promise-title">
        <Link href="/" className="sidenav-brand" aria-label="UFE">
          <LogoMark size={40} onDeep />
          <span>UFE</span>
        </Link>
        <div className="auth-promise-body">
          <h2 id="promise-title">{m.home.title}</h2>
          <p className="auth-promise-lead">{m.home.lead}</p>
          <figure className="auth-example">
            <figcaption className="auth-example-head">
              <span>{t.exampleLabel}</span>
              <span className="tag tag-example">{t.exampleTag}</span>
            </figcaption>
            <p className="auth-example-figure num">{money('1845000')}</p>
            <dl className="auth-example-lines">
              <div>
                <dt>{t.exampleCash}</dt>
                <dd className="num">{money('4220000')}</dd>
              </div>
              <div>
                <dt>{t.exampleCommitments}</dt>
                <dd className="num is-out">−{money('2375000')}</dd>
              </div>
            </dl>
            <div className="split-bar" aria-hidden="true">
              <span style={{ width: '44%' }} />
              <span style={{ width: '56%' }} />
            </div>
          </figure>
        </div>
        <ul className="auth-points">
          <li>{t.private}</li>
          <li>{m.home.promise}</li>
        </ul>
      </section>

      <div className="auth-panel">
        <p className="auth-switch">
          <span>{m.signIn.noAccount}</span>
          <Link href="/registro" className="btn btn-ghost">
            {m.signIn.register}
          </Link>
        </p>
        <SignInForm m={m.signIn} next={next} />
        <div className="auth-foot">
          <LanguageSwitcher current={locale} label={m.language.label} />
        </div>
      </div>
    </div>
  );
}
