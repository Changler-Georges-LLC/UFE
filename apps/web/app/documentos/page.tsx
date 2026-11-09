import Link from 'next/link';
import { redirect } from 'next/navigation';
import { AttachToTarget, ExpiryControl } from '@/components/DocumentControls';
import { ATTACHMENT_TARGETS, type AttachmentTarget, type AttachmentView, fileUrl, targetHref } from '@/lib/documents';
import { format, MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

interface SpaceDetail {
  space: Omit<SpaceSummary, 'isActive'>;
  permissions: { canPost: boolean };
}

/**
 * US-064 / FR-125, FR-126: the space's documents, found by what they prove — every one, one kind of
 * link, or words — what expires soon first; or, from a commitment or an asset, that one's documents.
 */
export default async function DocumentsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const t = MESSAGES[locale].library;
  const detail = await apiGet<SpaceDetail>(`/v1/spaces/${spaceId}`);
  if (!detail.ok) redirect('/inicio');
  const { space, permissions } = detail.data;
  const params = await searchParams;
  const q = typeof params.q === 'string' ? params.q.slice(0, 100) : '';
  const kind = typeof params.tipo === 'string' && (ATTACHMENT_TARGETS as readonly string[]).includes(params.tipo) ? (params.tipo as AttachmentTarget) : null;
  // ?para=obligation:<id> or asset:<id>: one thing's documents, with the way to add more.
  const para = typeof params.para === 'string' ? /^(obligation|asset):([0-9a-f-]{36})$/.exec(params.para) : null;
  const tag = locale === 'es' ? 'es-DO' : locale;
  const day = (iso: string) => new Intl.DateTimeFormat(tag, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(new Date());

  const row = (d: AttachmentView) => (
    <li key={d.id} id={`d-${d.id}`} className="entry-row sale-row">
      <span className="entry-main">
        <a href={fileUrl(spaceId, d.id, d.current.version)} target="_blank" rel="noopener" className="person-name">
          {d.label ?? d.current.filename}
        </a>
        <span className="hint-text">
          {t.kindOf[d.target.kind]}: <Link href={targetHref(d.target)}>{d.target.label}</Link> · {d.current.filename} · {format(t.version, { n: String(d.current.version) })}
        </span>
        <span className={`hint-text block ${d.expiresOn && d.expiresOn < today ? 'budget-over' : ''}`}>
          {d.expiresOn ? format(d.expiresOn < today ? t.expired : t.expiresIn, { date: day(d.expiresOn) }) : t.noExpiry}
        </span>
      </span>
      <span className="expected-actions sale-pay">
        <a href={fileUrl(spaceId, d.id, d.current.version)} target="_blank" rel="noopener" className="btn btn-ghost btn-small">
          {t.open}
        </a>
        {permissions.canPost && <ExpiryControl spaceId={spaceId} attachmentId={d.id} expiresOn={d.expiresOn} m={t} />}
      </span>
    </li>
  );

  const head = (
    <div className="page-head">
      <Link href={para ? '/documentos' : '/inicio'} className="back-link">
        {para ? `← ${t.allLink}` : t.back}
      </Link>
      <h1>{t.title}</h1>
      <p className="hint-text">{t.lead}</p>
    </div>
  );

  if (para) {
    const [, targetKind, targetId] = para as unknown as [string, 'obligation' | 'asset', string];
    const res = await apiGet<{ attachments: AttachmentView[] }>(`/v1/spaces/${spaceId}/${targetKind === 'obligation' ? 'obligations' : 'assets'}/${targetId}/attachments`);
    if (!res.ok) redirect('/documentos');
    const list = res.data.attachments;
    const name = list[0]?.target.label ?? (typeof params.nombre === 'string' ? params.nombre.slice(0, 120) : '');
    return (
      <div className="dash">
        {head}
        <section className="card wide-card" aria-labelledby="for-title">
          <h2 id="for-title">{format(t.forTitle, { name })}</h2>
          {list.length === 0 ? <p className="hint-text">{t.forEmpty}</p> : <ul className="entries">{list.map(row)}</ul>}
          {permissions.canPost && <AttachToTarget spaceId={spaceId} kind={targetKind} targetId={targetId} m={t} />}
        </section>
      </div>
    );
  }

  const query = new URLSearchParams({ ...(kind ? { kind } : {}), ...(q ? { q } : {}) }).toString();
  const [found, expiring] = await Promise.all([
    apiGet<{ documents: AttachmentView[] }>(`/v1/spaces/${spaceId}/documents${query ? `?${query}` : ''}`),
    apiGet<{ documents: AttachmentView[] }>(`/v1/spaces/${spaceId}/documents/expiring`),
  ]);
  const documents = found.ok ? found.data.documents : [];
  const soon = expiring.ok ? expiring.data.documents : [];

  return (
    <div className="dash">
      {head}
      <div className="stack-lg">
        {/* FR-126: what is about to stop being valid comes first. */}
        {soon.length > 0 && !q && !kind && (
          <section className="card wide-card" aria-labelledby="expiring-title">
            <h2 id="expiring-title">{t.expiringTitle}</h2>
            <ul className="entries">{soon.map(row)}</ul>
          </section>
        )}
        <section className="card wide-card" aria-labelledby="all-title">
          <h2 id="all-title" className="visually-hidden">
            {t.title}
          </h2>
          <form method="get" className="field" role="search">
            <label htmlFor="doc-search">{t.search}</label>
            <div className="input-row">
              <input id="doc-search" name="q" defaultValue={q} placeholder={t.searchHint} />
              {kind && <input type="hidden" name="tipo" value={kind} />}
              <button type="submit">{t.search}</button>
            </div>
          </form>
          <nav className="expected-actions" aria-label={t.title}>
            {(['all', ...ATTACHMENT_TARGETS] as const).map((k) => {
              const on = (k === 'all' && !kind) || k === kind;
              const href = `/documentos?${new URLSearchParams({ ...(k !== 'all' ? { tipo: k } : {}), ...(q ? { q } : {}) }).toString()}`;
              return (
                <Link key={k} href={href} className={`btn btn-small ${on ? 'btn-primary' : 'btn-ghost'}`} aria-current={on ? 'page' : undefined}>
                  {t.kinds[k]}
                </Link>
              );
            })}
          </nav>
          {documents.length === 0 ? <p className="hint-text">{t.empty}</p> : <ul className="entries">{documents.map(row)}</ul>}
        </section>
      </div>
    </div>
  );
}
