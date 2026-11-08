import Link from 'next/link';
import { redirect } from 'next/navigation';
import { AUDIT_FILTERS, AUDIT_OBJECTS, type AuditEvent, auditHref } from '@/lib/audit';
import { format, MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

interface SpaceDetail {
  space: Omit<SpaceSummary, 'isActive'>;
}

const FILTERS = AUDIT_FILTERS;

/**
 * US-067 / FR-135, FR-136: who changed what and when, newest first — the owner's to read. Each line
 * names the person, the time, the request, and the record before and after by its fingerprint.
 */
export default async function AuditPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.audit;
  const detail = await apiGet<SpaceDetail>(`/v1/spaces/${spaceId}`);
  if (!detail.ok) redirect('/inicio');
  const { space } = detail.data;
  const params = await searchParams;
  const table = typeof params.tabla === 'string' && /^[a-z_]{1,63}$/.test(params.tabla) ? params.tabla : null;
  const object = typeof params.objeto === 'string' && /^[0-9a-f-]{36}$/.test(params.objeto) ? params.objeto : null;
  const before = typeof params.antes === 'string' && /^\d{1,18}$/.test(params.antes) ? params.antes : null;

  const head = (
    <div className="page-head">
      <Link href={object || table ? '/auditoria' : '/inicio'} className="back-link">
        {object || table ? t.backAll : t.back}
      </Link>
      <h1>{t.title}</h1>
      <p className="hint-text">{t.lead}</p>
    </div>
  );

  if (space.role !== 'owner') {
    return (
      <div className="dash">
        {head}
        <p className="notice notice-info">{t.ownerOnly}</p>
      </div>
    );
  }

  const query = new URLSearchParams({ limit: '50', ...(table ? { table } : {}), ...(object ? { object } : {}), ...(before ? { before } : {}) });
  const res = await apiGet<{ events: AuditEvent[]; next: number | null }>(`/v1/spaces/${spaceId}/audit?${query}`);
  const events = res.ok ? res.data.events : [];
  const next = res.ok ? res.data.next : null;
  const tag = locale === 'es' ? 'es-DO' : locale;
  const moment = (iso: string) => new Intl.DateTimeFormat(tag, { dateStyle: 'medium', timeStyle: 'medium', timeZone: space.timezone }).format(new Date(iso));
  const objectName = (name: string) => ((AUDIT_OBJECTS as readonly string[]).includes(name) ? t.objects[name as (typeof AUDIT_OBJECTS)[number]] : t.otherObject);
  const short = (hash: string | null) => (hash ? hash.slice(0, 12) : '—');
  const filterHref = (f: string | null) => (f ? `/auditoria?tabla=${f}` : '/auditoria');

  return (
    <div className="dash">
      {head}
      <div className="stack-lg">
        {!object && (
          <nav className="expected-actions" aria-label={t.filterLabel}>
            {[null, ...FILTERS].map((f) => (
              <Link key={f ?? 'all'} href={filterHref(f)} className={`btn btn-small ${table === f ? 'btn-primary' : 'btn-ghost'}`} aria-current={table === f ? 'page' : undefined}>
                {f ? t.filters[f] : t.all}
              </Link>
            ))}
          </nav>
        )}
        <section className="card wide-card" aria-labelledby="audit-title">
          <h2 id="audit-title">{object ? t.oneObject : table && (FILTERS as readonly string[]).includes(table) ? t.filters[table as (typeof FILTERS)[number]] : t.recent}</h2>
          {!res.ok ? (
            <p className="notice notice-error">{t.unavailable}</p>
          ) : events.length === 0 ? (
            <p className="hint-text">{t.empty}</p>
          ) : (
            <ul className="entries">
              {events.map((e) => {
                const href = e.objectId ? auditHref(e.objectTable, e.objectId) : null;
                const what = objectName(e.objectTable);
                return (
                  <li key={e.id} className="entry-row sale-row">
                    <span className="entry-main">
                      <span className="person-name">
                        {format(t.line, { who: e.actor?.email ?? t.system, action: t.actions[e.action], what: e.hidden ? t.privateObject : what })}
                      </span>
                      <span className="hint-text block">
                        {moment(e.at)} · {t.request} <code>{e.requestId ? e.requestId.slice(0, 13) : '—'}</code>
                        {e.changed && e.changed.length > 0 && ` · ${format(t.changed, { n: String(e.changed.length) })}`}
                      </span>
                      {!e.hidden && (
                        <details className="hint-text">
                          <summary>{t.references}</summary>
                          <span className="block">
                            {t.objectId}: <code>{e.objectId ?? '—'}</code>
                          </span>
                          <span className="block">
                            {t.before}: <code>{short(e.beforeHash)}</code> → {t.after}: <code>{short(e.afterHash)}</code>
                          </span>
                          {e.changed && e.changed.length > 0 && <span className="block">{e.changed.join(', ')}</span>}
                          {e.requestId && (
                            <span className="block">
                              {t.request}: <code>{e.requestId}</code>
                            </span>
                          )}
                        </details>
                      )}
                    </span>
                    {href && (
                      <Link href={href} className="btn btn-ghost btn-small">
                        {t.see}
                      </Link>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {next && (
            <Link className="btn btn-ghost btn-block" href={`/auditoria?${new URLSearchParams({ ...(table ? { tabla: table } : {}), ...(object ? { objeto: object } : {}), antes: String(next) })}`}>
              {t.older}
            </Link>
          )}
        </section>
      </div>
    </div>
  );
}
