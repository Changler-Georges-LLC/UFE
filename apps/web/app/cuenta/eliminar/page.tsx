import Link from 'next/link';
import { redirect } from 'next/navigation';
import { CancelDeletion, ConfirmDeletion } from '@/components/DeletionForms';
import type { AccountDeletionPreview, SpaceKind } from '@/lib/deletion';
import { format, MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import { apiGet, getCurrentSession } from '@/lib/session.server';

/**
 * US-068 / FR-137, AC-12.4: deleting the account, as a decision — what goes, what you leave, what
 * stays and for how long, the export first (FR-138), then the password; and, while the delay runs,
 * the way back.
 */
export default async function DeleteAccountPage() {
  const session = await getCurrentSession();
  if (!session) redirect('/entrar');
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.deletion;
  const res = await apiGet<{ deletion: AccountDeletionPreview }>('/v1/me/deletion');
  if (!res.ok) redirect('/inicio');
  const d = res.data.deletion;
  const tag = locale === 'es' ? 'es-DO' : locale;
  const when = (iso: string) => new Intl.DateTimeFormat(tag, { dateStyle: 'long', timeZone: 'America/Santo_Domingo' }).format(new Date(iso));
  const label = (s: { kind: SpaceKind; name: string | null }) => (s.kind === 'personal' ? m.spaceKinds.personal : `${m.spaceKinds[s.kind]} · ${s.name ?? ''}`);

  return (
    <div className="dash">
      <div className="page-head">
        <Link href="/inicio" className="back-link">
          {t.back}
        </Link>
        <h1>{t.account.title}</h1>
        <p className="hint-text">{format(t.account.lead, { days: String(d.delayDays) })}</p>
      </div>
      <div className="stack-lg">
        {d.state?.status === 'scheduled' && (
          <section className="card wide-card" aria-labelledby="scheduled-title">
            <h2 id="scheduled-title">{t.account.scheduledTitle}</h2>
            <p className="notice notice-info">{format(t.account.scheduled, { date: when(d.state.scheduledFor) })}</p>
            <CancelDeletion m={t} />
          </section>
        )}
        {d.state?.status === 'blocked' && <p className="notice notice-error">{t.account.blocked}</p>}

        <section className="card wide-card" aria-labelledby="export-title">
          <h2 id="export-title">{t.exportTitle}</h2>
          <p className="hint-text">{t.exportHelp}</p>
          <a className="btn btn-primary btn-block" href="/exportar/descargar?espacio=todos" download>
            {t.exportAll}
          </a>
        </section>

        <section className="card wide-card" aria-labelledby="goes-title">
          <h2 id="goes-title">{t.account.goesTitle}</h2>
          <ul className="entries">
            {d.deletes.map((s) => (
              <li key={s.id} className="entry-row">
                <span className="entry-main">
                  <span className="person-name">{label(s)}</span>
                  <span className="hint-text">{format(t.counts, { entries: String(s.entries), documents: String(s.documents) })}</span>
                </span>
              </li>
            ))}
            <li className="entry-row">
              <span className="person-name">{t.account.signIn}</span>
            </li>
          </ul>
          {d.leaves.length > 0 && (
            <>
              <h3>{t.account.leavesTitle}</h3>
              <p className="hint-text">{t.account.leavesHelp}</p>
              <ul className="entries">
                {d.leaves.map((s) => (
                  <li key={s.id} className="entry-row">
                    <span className="person-name">{label(s)}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>

        <section className="card wide-card" aria-labelledby="stays-title">
          <h2 id="stays-title">{format(t.retainedTitle, { years: String(d.retentionYears) })}</h2>
          <ul className="stack">
            {d.retained.map((k) => (
              <li key={k} className="hint-text">
                {t.retained[k]}
              </li>
            ))}
          </ul>
        </section>

        {!d.state && (
          <section className="card wide-card" aria-labelledby="confirm-title">
            <h2 id="confirm-title">{t.account.confirmTitle}</h2>
            {d.blockers.length > 0 ? (
              <>
                <p className="notice notice-error">{t.account.blockersHelp}</p>
                <ul className="entries">
                  {d.blockers.map((s) => (
                    <li key={s.id} className="entry-row">
                      <span className="person-name">{label(s)}</span>
                      <span className="hint-text">{format(t.others, { n: String(s.otherMembers) })}</span>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <ConfirmDeletion path="/v1/me/deletion" offerId={d.offerId} m={t} confirmLabel={t.account.confirm} understand={format(t.account.understand, { days: String(d.delayDays) })} done="/cuenta/eliminar" />
            )}
          </section>
        )}
      </div>
    </div>
  );
}
