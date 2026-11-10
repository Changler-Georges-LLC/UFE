import Link from 'next/link';
import { may } from '@/lib/review';
import { notFound, redirect } from 'next/navigation';
import { EntryDimensions } from '@/components/DimensionForms';
import { ExpiryControl } from '@/components/DocumentControls';
import type { DimensionsView } from '@/lib/dimensions';
import { AttachToEntry, ReplaceDocument } from '@/components/EntryDocuments';
import { type AttachmentView, fileUrl, sizeText, type StorageUsage } from '@/lib/documents';
import { format, MESSAGES } from '@/lib/i18n';
import { accountName, type LedgerAccount, type LedgerEntry } from '@/lib/ledger';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

interface SpaceDetail {
  space: Omit<SpaceSummary, 'isActive'>;
  permissions: { canPost: boolean };
}

/** US-062 / AC-11.5: an entry, opened — its lines, and the documents that prove it, each one action away. */
export default async function EntryPage({ params }: { params: Promise<{ entryId: string }> }) {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const { entryId } = await params;
  if (!/^[0-9a-f-]{36}$/.test(entryId)) notFound();
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.entryPage;
  const [detail, entryRes, attachmentsRes, accountsRes, usageRes] = await Promise.all([
    apiGet<SpaceDetail>(`/v1/spaces/${spaceId}`),
    apiGet<{ entry: LedgerEntry }>(`/v1/spaces/${spaceId}/entries/${entryId}`),
    apiGet<{ attachments: AttachmentView[] }>(`/v1/spaces/${spaceId}/entries/${entryId}/attachments`),
    apiGet<{ accounts: LedgerAccount[] }>(`/v1/spaces/${spaceId}/accounts`),
    apiGet<{ usage: StorageUsage }>(`/v1/spaces/${spaceId}/documents/usage`),
  ]);
  if (!detail.ok) redirect('/inicio');
  if (!entryRes.ok || !attachmentsRes.ok) notFound();
  const { space, permissions } = detail.data;
  const entry = entryRes.data.entry;
  const accounts = new Map((accountsRes.ok ? accountsRes.data.accounts : []).map((a) => [a.id, a]));
  const money = (minor: string) => formatMinor(minor, space.functionalCurrency, locale);
  // US-121: in a business, an entry with income or expense can be put in a cost centre and a project.
  const hasResults = entry.lines.some((l) => ['income', 'expense'].includes(accounts.get(l.accountId)?.type ?? ''));
  const dims =
    space.kind === 'business' && permissions.canPost && hasResults ? await apiGet<DimensionsView>(`/v1/spaces/${spaceId}/dimensions?month=${entry.date.slice(0, 7)}`) : null;
  const dimensionValues = dims?.ok ? dims.data.values : [];
  const tag = locale === 'es' ? 'es-DO' : locale;
  const day = (iso: string) => new Intl.DateTimeFormat(tag, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso.slice(0, 10)}T00:00:00Z`));
  // A moment (an upload), not a date: read in the space's own clock, or an evening upload shows as tomorrow.
  const moment = (iso: string) => new Intl.DateTimeFormat(tag, { day: 'numeric', month: 'long', year: 'numeric', timeZone: space.timezone }).format(new Date(iso));
  const usage = usageRes.ok ? usageRes.data.usage : null;
  const list = attachmentsRes.data.attachments;

  return (
    <div className="dash">
      <div className="page-head">
        <Link href="/libro" className="back-link">
          {t.back}
        </Link>
        <h1>{entry.description}</h1>
        <p className="hint-text">
          {t.title} · {day(entry.date)}
        </p>
        {entry.reversedByEntryId && <p className="hint-text">{t.reversed}</p>}
        {entry.reversesEntryId && <p className="hint-text">{t.reversal}</p>}
        {/* US-067 / AC-12.3: the owner opens the entry's trail — who created it, when, in which request. */}
        {space.role === 'owner' && (
          <p className="hint-text">
            <Link href={`/auditoria?objeto=${entry.id}`}>{m.audit.entryLink}</Link>
          </p>
        )}
        {/* E31 / FR-307: a reviewer flags this entry, or asks for its document, without touching it. */}
        {space.kind === 'business' && may('raise', space.role) && (
          <p className="hint-text">
            <Link href={`/revision?movimiento=${entry.id}`}>{m.review.flagEntry}</Link>
          </p>
        )}
      </div>
      <div className="dash-grid">
        <div className="stack-lg">
          {/* AC-11.5: the documents first — opening the entry, the evidence is right there. */}
          <section className="card wide-card" aria-labelledby="docs-title">
            <h2 id="docs-title">{t.documentsTitle}</h2>
            {list.length === 0 ? (
              <p className="hint-text">{t.documentsEmpty}</p>
            ) : (
              <ul className="entries">
                {list.map((a) => {
                  const name = a.label ?? a.current.filename;
                  return (
                    <li key={a.id} className="entry-row sale-row">
                      <span className="entry-main">
                        <a href={fileUrl(spaceId, a.id, a.current.version)} target="_blank" rel="noopener" className="person-name">
                          {name}
                        </a>
                        <span className="hint-text">
                          {a.label && `${a.current.filename} · `}
                          {format(t.version, { n: String(a.current.version) })} · {t.current} · {format(t.uploadedOn, { date: moment(a.current.uploadedAt) })} · {sizeText(a.current.sizeBytes, locale)}
                        </span>
                        {/* AC-11.4: the originals stay retrievable. */}
                        {a.versions.length > 1 && (
                          <span className="hint-text block">
                            {t.history}:{' '}
                            {a.versions
                              .filter((v) => !v.current)
                              .map((v, i) => (
                                <span key={v.version}>
                                  {i > 0 && ' · '}
                                  <a href={fileUrl(spaceId, a.id, v.version)} target="_blank" rel="noopener">
                                    {format(t.version, { n: String(v.version) })} ({v.filename})
                                  </a>
                                </span>
                              ))}
                          </span>
                        )}
                      </span>
                      <span className="expected-actions sale-pay">
                        <a href={fileUrl(spaceId, a.id, a.current.version)} target="_blank" rel="noopener" className="btn btn-ghost btn-small">
                          {t.open}
                        </a>
                        {permissions.canPost && <ReplaceDocument spaceId={spaceId} attachmentId={a.id} label={name} m={t} />}
                        {/* FR-126: a warranty or a policy on an entry can carry its expiry too. */}
                        {permissions.canPost && <ExpiryControl spaceId={spaceId} attachmentId={a.id} expiresOn={a.expiresOn} m={m.library} />}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
            {permissions.canPost && (
              <>
                {/* FR-130: the limits, stated before anyone picks a file. */}
                {usage && (
                  <p className="hint-text">
                    {format(t.limits, { max: sizeText(usage.maxFileBytes, locale), used: sizeText(usage.usedBytes, locale), limit: sizeText(usage.limitBytes, locale) })}
                  </p>
                )}
                <AttachToEntry spaceId={spaceId} entryId={entry.id} m={t} />
              </>
            )}
          </section>
          <section className="card wide-card" aria-labelledby="lines-title">
            <h2 id="lines-title">{t.lines}</h2>
            {/* FR-024, AC-02.8: the transaction currency, its rate and where the rate came from, kept on the entry. */}
            {entry.fx && <p className="hint-text">{format(t.fx, { currency: entry.fx.currency, rate: entry.fx.rate, source: entry.fx.rateSource })}</p>}
            <ul className="entries">
              {entry.lines.map((l) => {
                const account = accounts.get(l.accountId);
                return (
                  <li key={l.lineNo} className="entry-row">
                    <span className="entry-main">
                      {account ? (
                        <Link href={`/libro/cuentas/${account.id}`} className="person-name">
                          {accountName(account, m.accountNames)}
                        </Link>
                      ) : (
                        <span className="person-name">—</span>
                      )}
                      <span className="hint-text">{l.direction === 'debit' ? t.debit : t.credit}</span>
                      {l.foreignAmountMinor !== undefined && entry.fx && <span className="hint-text">{formatMinor(l.foreignAmountMinor, entry.fx.currency, locale)}</span>}
                    </span>
                    <span className="num entry-amount">{money(l.amountMinor)}</span>
                  </li>
                );
              })}
            </ul>
          </section>
          {dimensionValues.length > 0 && (
            <EntryDimensions spaceId={spaceId} entryId={entry.id} values={dimensionValues} current={entry.dimensions ?? { costCentreId: null, projectId: null }} m={m.dimensions} />
          )}
        </div>
      </div>
    </div>
  );
}
