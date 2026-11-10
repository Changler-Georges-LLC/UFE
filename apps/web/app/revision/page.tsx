import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ItemActions, PrepareClose, RaiseForm } from '@/components/ReviewForms';
import type { AttachmentView } from '@/lib/documents';
import { format, MESSAGES } from '@/lib/i18n';
import { accountName, type LedgerAccount, type LedgerEntry } from '@/lib/ledger';
import { getLocale } from '@/lib/locale.server';
import { may, type Preparation, recentMonths, type ReviewItem } from '@/lib/review';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

/**
 * E31 / US-131 / FR-307: review that stays review — flags, document requests and comments, answered by
 * whoever keeps the books, and months prepared for closing by someone who may not close them.
 */
export default async function ReviewPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.review;
  const detail = await apiGet<{ space: Omit<SpaceSummary, 'isActive'> }>(`/v1/spaces/${spaceId}`);
  if (!detail.ok) redirect('/inicio');
  const { space } = detail.data;
  const head = (
    <div className="page-head">
      <Link href="/inicio" className="back-link">
        {t.back}
      </Link>
      <h1>{t.title}</h1>
      <p className="hint-text">{t.lead}</p>
      {space.role === 'professional' && (
        <Link href="/mis-clientes" className="btn btn-ghost btn-small">
          {t.myClients}
        </Link>
      )}
    </div>
  );
  if (space.kind !== 'business') {
    return (
      <div className="dash">
        {head}
        <p className="notice notice-info">{t.businessOnly}</p>
      </div>
    );
  }
  const q = await searchParams;
  const entryParam = typeof q.movimiento === 'string' && /^[0-9a-f-]{36}$/.test(q.movimiento) ? q.movimiento : null;
  const [items, preps, accounts, docs, entryRes] = await Promise.all([
    apiGet<{ items: ReviewItem[] }>(`/v1/spaces/${spaceId}/review-items`),
    apiGet<{ preparations: Preparation[] }>(`/v1/spaces/${spaceId}/close-preparations`),
    apiGet<{ accounts: LedgerAccount[] }>(`/v1/spaces/${spaceId}/accounts`),
    may('answer', space.role) ? apiGet<{ documents: AttachmentView[] }>(`/v1/spaces/${spaceId}/documents`) : Promise.resolve(null),
    entryParam ? apiGet<{ entry: LedgerEntry }>(`/v1/spaces/${spaceId}/entries/${entryParam}`) : Promise.resolve(null),
  ]);
  const list = items.ok ? items.data.items : [];
  const preparations = preps.ok ? preps.data.preparations : [];
  const accountOptions = (accounts.ok ? accounts.data.accounts : []).filter((a) => !a.isGroup && !a.archived).map((a) => ({ id: a.id, label: `${a.code} · ${accountName(a, m.accountNames)}` }));
  const documents = docs?.ok ? docs.data.documents.map((d) => ({ id: d.id, label: d.label ?? d.current.filename })) : [];
  const entry = entryRes?.ok ? { id: entryRes.data.entry.id, label: entryRes.data.entry.description } : null;
  const tag = locale === 'es' ? 'es-DO' : locale;
  const moment = (iso: string) => new Intl.DateTimeFormat(tag, { dateStyle: 'medium', timeStyle: 'short', timeZone: space.timezone }).format(new Date(iso));
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(new Date());
  const months = recentMonths(today);
  const open = list.filter((i) => i.state === 'open');
  const settled = list.filter((i) => i.state !== 'open');

  const card = (i: ReviewItem) => (
    <li key={i.id} className="card wide-card stack">
      <div className="card-head">
        <span className="person-name">{format(t.itemTitle, { kind: t.kinds[i.kind], target: i.target.kind === 'month' ? format(t.targets.monthOf, { month: i.target.label }) : i.target.label })}</span>
        <span className={`tag ${i.state === 'open' ? 'tag-orange' : 'tag-blue'}`}>{t.states[i.state]}</span>
      </div>
      <p>{i.note}</p>
      <p className="hint-text">{format(t.raisedBy, { who: i.raisedBy.email, when: moment(i.createdAt) })}</p>
      {i.comments.length > 0 && (
        <ul className="entries">
          {i.comments.map((c) => (
            <li key={c.id} className="entry-row">
              <span className="entry-main">
                <span>{c.body}</span>
                <span className="hint-text">{format(t.commentBy, { who: c.author.email, when: moment(c.createdAt) })}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
      {i.state === 'answered' && (
        <p className="notice notice-ok">{format(i.attachmentId ? t.answeredWithDocument : t.answered, { who: i.settledBy?.email ?? '', answer: i.answer ?? '' })}</p>
      )}
      {i.state === 'open' && <ItemActions spaceId={spaceId} itemId={i.id} kind={i.kind} can={i.can} documents={documents} m={t} />}
    </li>
  );

  return (
    <div className="dash">
      {head}
      {may('raise', space.role) && <RaiseForm spaceId={spaceId} months={months} accounts={accountOptions} entry={entry} m={t} />}

      <section aria-labelledby="open-title" className="stack">
        <h2 id="open-title">{format(t.openTitle, { n: String(open.length) })}</h2>
        {open.length === 0 ? <p className="hint-text">{t.noneOpen}</p> : <ul className="card-list">{open.map(card)}</ul>}
      </section>

      {may('prepare', space.role) && <PrepareClose spaceId={spaceId} months={months} m={t} />}
      <section className="card wide-card" aria-labelledby="prep-title">
        <h2 id="prep-title">{t.preparedTitle}</h2>
        {preparations.length === 0 ? (
          <p className="hint-text">{t.nonePrepared}</p>
        ) : (
          <ul className="entries">
            {preparations.map((p) => (
              <li key={p.id} className="entry-row">
                <span className="entry-main">
                  <span className="person-name">{format(t.preparedLine, { month: p.month, who: p.preparedBy.email })}</span>
                  <span className="hint-text">{p.canClose ? t.preparedReady : format(p.blockers.length === 1 ? t.preparedBlockedOne : t.preparedBlocked, { n: String(p.blockers.length) })}</span>
                  {p.note && <span className="hint-text">{p.note}</span>}
                </span>
                {p.closed ? (
                  <span className="tag tag-blue">{t.closed}</span>
                ) : may('close', space.role) ? (
                  <Link href={`/cierre?mes=${p.month}`} className="btn btn-ghost btn-small">
                    {t.goClose}
                  </Link>
                ) : (
                  <span className="tag tag-orange">{t.awaitingClose}</span>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {settled.length > 0 && (
        <section aria-labelledby="settled-title" className="stack">
          <h2 id="settled-title">{t.settledTitle}</h2>
          <ul className="card-list">{settled.map(card)}</ul>
        </section>
      )}
    </div>
  );
}
