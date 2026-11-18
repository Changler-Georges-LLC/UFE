import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { TaxDetermination } from '@/components/TaxDetermination';
import { ConfirmTaxProfile, ReviseStep } from '@/components/TaxProfileForms';
import { format, MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';
import type { TaxDeterminationView } from '@/lib/tax-profile';

interface SpaceDetail {
  space: Omit<SpaceSummary, 'isActive'>;
  permissions: { canPost: boolean };
}

/**
 * E16 / US-087 / AC-16.2: one questionnaire, step by step — each answer, the rule row behind it and its
 * sources — with each answer changeable on its own. A change is a new determination linked to this one.
 */
export default async function TaxDeterminationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const all = MESSAGES[locale];
  const t = all.taxProfile;
  const detail = await apiGet<SpaceDetail>(`/v1/spaces/${spaceId}`);
  if (!detail.ok) redirect('/inicio');
  const { space, permissions } = detail.data;
  if (space.kind !== 'business') redirect('/perfil-fiscal');
  const res = await apiGet<{ determination: TaxDeterminationView }>(`/v1/spaces/${spaceId}/tax-determinations/${id}`);
  if (!res.ok) notFound();
  const d = res.data.determination;
  const tag = locale === 'es' ? 'es-DO' : locale;
  const when = (iso: string) => new Intl.DateTimeFormat(tag, { day: 'numeric', month: 'long', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: space.timezone }).format(new Date(iso));
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(new Date());
  const label = (q: TaxDeterminationView['steps'][number]['question']) => t.questions[q].label;
  const answerText = (q: TaxDeterminationView['steps'][number]['question'], a: string) => (t.questions[q].options as Record<string, string>)[a] ?? a;
  // Only the newest of a chain is worked on; an older one is read, and points forward.
  const editable = permissions.canPost && d.revisedBy.length === 0;

  return (
    <div className="dash">
      <div className="page-head">
        <Link href="/perfil-fiscal" className="back-link">
          {t.detail.back}
        </Link>
        <h1>{format(t.detail.title, { date: when(d.createdAt) })}</h1>
        <p className="hint-text">{t.detail.lead}</p>
      </div>
      {!d.ruleSet.signed && (
        <p className="notice notice-error" role="note">
          {t.unsigned}
        </p>
      )}
      <section className="card wide-card stack" aria-label={format(t.detail.title, { date: when(d.createdAt) })}>
        {d.revises && (
          <p className="notice notice-info">
            {format(t.detail.revises, { question: label(d.revises.question), previous: answerText(d.revises.question, d.revises.previousAnswer) })}{' '}
            <Link href={`/perfil-fiscal/${d.revises.id}`}>{t.detail.openPrevious}</Link>
          </p>
        )}
        {d.revisedBy.length > 0 && (
          <div className="notice notice-info" role="note">
            <p>{t.detail.stale}</p>
            <p>{t.detail.revisedBy}</p>
            <ul>
              {d.revisedBy.map((r) => (
                <li key={r.id}>
                  <Link href={`/perfil-fiscal/${r.id}`}>{format(t.detail.revisedLine, { date: when(r.createdAt), question: label(r.question) })}</Link>
                </li>
              ))}
            </ul>
          </div>
        )}
        <TaxDetermination
          d={d}
          t={t}
          rules={all.rules}
          locale={locale}
          actions={
            editable
              ? Object.fromEntries(d.steps.map((s) => [s.question, <ReviseStep key={s.question} spaceId={spaceId} determinationId={d.id} question={s.question} answer={s.answer} m={t} />]))
              : undefined
          }
        />
        {editable && d.outcome === 'determined' && <ConfirmTaxProfile spaceId={spaceId} determinationId={d.id} taxId="" today={today} m={t} />}
      </section>
    </div>
  );
}
