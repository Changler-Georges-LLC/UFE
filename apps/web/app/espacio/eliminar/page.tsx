import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ConfirmDeletion } from '@/components/DeletionForms';
import type { SpaceDeletionPreview } from '@/lib/deletion';
import { format, MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import { apiGet, getCurrentSession } from '@/lib/session.server';

/**
 * US-068 / FR-138, AC-01.5: deleting the space you are in — its export first, then the password. A
 * personal space is never deleted on its own; a space with other people in it waits until it has none.
 */
export default async function DeleteSpacePage() {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.deletion;
  const res = await apiGet<{ deletion: SpaceDeletionPreview }>(`/v1/spaces/${session.activeSpaceId}/deletion`);
  const head = (title: string) => (
    <div className="page-head">
      <Link href="/inicio" className="back-link">
        {t.back}
      </Link>
      <h1>{title}</h1>
    </div>
  );
  if (!res.ok) {
    return (
      <div className="dash">
        {head(t.space.title)}
        <p className="notice notice-info">{t.space.ownerOnly}</p>
      </div>
    );
  }
  const d = res.data.deletion;
  const name = d.space.kind === 'personal' ? m.spaceKinds.personal : `${m.spaceKinds[d.space.kind]} · ${d.space.name ?? ''}`;

  return (
    <div className="dash">
      {head(format(t.space.titleOf, { space: name }))}
      <div className="stack-lg">
        {d.refusal === 'personal_space_not_deletable' ? (
          <section className="card wide-card">
            <p className="notice notice-info">{t.space.personal}</p>
            <Link href="/exportar" className="btn btn-primary btn-block">
              {t.exportAll}
            </Link>
            <Link href="/cuenta/eliminar" className="btn btn-ghost btn-block">
              {t.account.title}
            </Link>
          </section>
        ) : (
          <>
            <section className="card wide-card" aria-labelledby="export-title">
              <h2 id="export-title">{t.exportTitle}</h2>
              <p className="hint-text">{t.exportHelp}</p>
              <a className="btn btn-primary btn-block" href={`/exportar/descargar?espacio=${d.space.id}`} download>
                {format(t.space.exportOne, { space: name })}
              </a>
            </section>
            <section className="card wide-card" aria-labelledby="goes-title">
              <h2 id="goes-title">{t.space.goesTitle}</h2>
              <p className="hint-text">{format(t.counts, { entries: String(d.space.entries), documents: String(d.space.documents) })}</p>
              <p className="hint-text">{t.space.now}</p>
              <p className="hint-text">{t.space.trail}</p>
            </section>
            <section className="card wide-card" aria-labelledby="confirm-title">
              <h2 id="confirm-title">{t.space.confirmTitle}</h2>
              {d.refusal === 'space_has_members' ? (
                <p className="notice notice-error">{format(t.space.members, { n: String(d.space.otherMembers) })}</p>
              ) : (
                <ConfirmDeletion path={`/v1/spaces/${d.space.id}/deletion`} offerId={d.offerId} m={t} confirmLabel={t.space.confirm} understand={t.space.understand} done="/inicio" />
              )}
            </section>
          </>
        )}
      </div>
    </div>
  );
}
