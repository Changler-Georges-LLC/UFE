import Link from 'next/link';
import { redirect } from 'next/navigation';
import { InstanceRow, ObligationForm, StopObligation } from '@/components/ObligationControls';
import { RecordConfirmation } from '@/components/RecordConfirmation';
import { ReminderToggle } from '@/components/ReminderToggle';
import { format, MESSAGES } from '@/lib/i18n';
import type { LedgerAccount } from '@/lib/ledger';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import { bpsToPercentText, countryName, type ObligationsOutlook, type ObligationView, type PaymentConfirmation } from '@/lib/obligations';
import { SharesEditor } from '@/components/SharesEditor';
import { apiGet, getCurrentSession, type SpaceSummary } from '@/lib/session.server';

interface SpaceDetail {
  space: Omit<SpaceSummary, 'isActive'>;
  permissions: { canPost: boolean };
}

/** How far ahead "coming due" looks. */
const DUE_DAYS = 30;

/** US-023: bills and subscriptions — what is overdue, what comes due, and every commitment. */
export default async function CommitmentsPage() {
  const session = await getCurrentSession();
  if (!session?.activeSpaceId) redirect('/entrar');
  const spaceId = session.activeSpaceId;
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.obligations;

  const [detail, accountsRes, outlookRes, prefsRes, confirmationsRes] = await Promise.all([
    apiGet<SpaceDetail>(`/v1/spaces/${spaceId}`),
    apiGet<{ accounts: LedgerAccount[] }>(`/v1/spaces/${spaceId}/accounts`),
    apiGet<ObligationsOutlook>(`/v1/spaces/${spaceId}/obligations?days=${DUE_DAYS}`),
    apiGet<{ dueReminders: boolean }>('/v1/me/preferences'),
    apiGet<{ confirmations: PaymentConfirmation[] }>(`/v1/spaces/${spaceId}/payment-confirmations`),
  ]);
  if (!detail.ok || !accountsRes.ok || !outlookRes.ok) redirect('/inicio');
  const { space, permissions } = detail.data;
  const accounts = accountsRes.data.accounts;
  const o = outlookRes.data;
  const money = (minor: string) => formatMinor(minor, space.functionalCurrency, locale);
  const day = (iso: string) =>
    new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
  const cadence = (ob: ObligationView) =>
    format(t.cadences[ob.cadence], { day: String(ob.dayOfMonth ?? ''), date: day(ob.startsOn) });
  // US-116: what a payment provider reported — newest first; the ones already recorded are shown once.
  const confirmations = confirmationsRes.ok ? confirmationsRes.data.confirmations : [];
  const c = t.confirmations;
  const billOf = (rec: NonNullable<PaymentConfirmation['recorded']>) => o.obligations.find((ob) => ob.id === rec.obligationId)?.payee ?? c.recordedBill;
  // Ley 139-97: a due date on a weekend or a holiday, and the next day that is worked.
  const holidayNames = m.holidays.names as Record<string, string>;
  const noteFor = (dueOn: string): string | null => {
    const n = o.nonWorkingDays?.[dueOn];
    if (!n) return null;
    return format(t.nonWorking[n.reason], { name: n.holiday ? (holidayNames[n.holiday] ?? n.holiday) : '', date: day(n.nextWorkingDay) });
  };
  const rowProps = {
    spaceId,
    accounts,
    currency: space.functionalCurrency,
    today: o.asOf,
    locale,
    m: t,
    names: m.accountNames,
  };

  return (
    <div className="dash">
      <div className="page-head">
        <Link href="/inicio" className="back-link">
          {t.back}
        </Link>
        <h1>{t.title}</h1>
        <p className="hint-text">{t.lead}</p>
      </div>

      <div className="dash-grid">
        <div className="stack-lg">
          {o.lapsed.length > 0 && (
            <section className="card wide-card" aria-labelledby="lapsed-title">
              <div className="expected-findings">
                <h2 id="lapsed-title" className="subhead">
                  {t.lapsedTitle} · {money(o.totals.lapsedMinor)}
                </h2>
                <p className="hint-text">{t.lapsedLead}</p>
                <ul className="entries">
                  {o.lapsed.map((i) =>
                    permissions.canPost ? (
                      <InstanceRow key={`${i.obligationId}:${i.scheduledOn}`} instance={i} note={noteFor(i.dueOn)} {...rowProps} />
                    ) : (
                      <li key={`${i.obligationId}:${i.scheduledOn}`} className="entry-row">
                        <span className="entry-main">
                          <span className="person-name">{i.payee}</span>
                          <span className="hint-text">{day(i.dueOn)}</span>
                          {noteFor(i.dueOn) && <span className="hint-text non-working-note">{noteFor(i.dueOn)}</span>}
                        </span>
                        <span className="num entry-amount">{money(i.amountMinor)}</span>
                      </li>
                    ),
                  )}
                </ul>
              </div>
            </section>
          )}

          <section className="card wide-card" aria-labelledby="due-title">
            <h2 id="due-title">{t.dueTitle}</h2>
            {o.dueSoon.length === 0 ? (
              <p className="hint-text">{format(t.dueEmpty, { days: String(DUE_DAYS) })}</p>
            ) : (
              <>
                <p className="expected-total">{format(t.dueTotal, { amount: money(o.totals.dueSoonMinor), date: day(o.through) })}</p>
                <ul className="entries">
                  {o.dueSoon.map((i) =>
                    permissions.canPost ? (
                      <InstanceRow key={`${i.obligationId}:${i.scheduledOn}`} instance={i} note={noteFor(i.dueOn)} {...rowProps} />
                    ) : (
                      <li key={`${i.obligationId}:${i.scheduledOn}`} className="entry-row">
                        <span className="entry-main">
                          <span className="person-name">{i.payee}</span>
                          <span className="hint-text">
                            {t.states[i.state]} · {day(i.dueOn)}
                          </span>
                          {noteFor(i.dueOn) && <span className="hint-text non-working-note">{noteFor(i.dueOn)}</span>}
                        </span>
                        <span className="num entry-amount">{money(i.amountMinor)}</span>
                      </li>
                    ),
                  )}
                </ul>
              </>
            )}
          </section>

          {confirmations.length > 0 && (
            <section className="card wide-card" aria-labelledby="confirmations-title">
              <h2 id="confirmations-title">{c.title}</h2>
              <p className="hint-text">{c.lead}</p>
              <ul className="entries">
                {confirmations.map((p) => (
                  <li key={p.id} className="expected-row">
                    <div className="expected-line">
                      <span className="entry-main">
                        <span className="person-name">
                          {p.payee}{' '}
                          {p.label === 'provider_verified' ? <span className="tag tag-green">{c.verified}</span> : <span className="tag tag-orange">{c.status[p.status]}</span>}
                        </span>
                        <span className="hint-text">
                          {/* FR-269: only a confirmed payment is said to be paid. */}
                          {format(p.status === 'confirmed' ? c.paidOn : c.dated, { date: day(p.paidOn) })}
                          {p.confirmationCode && ` · ${format(c.code, { code: p.confirmationCode })}`}
                        </span>
                        {p.status !== 'confirmed' && <span className="hint-text block">{c.statusText[p.status]}</span>}
                        {p.history.length > 1 && <span className="hint-text block">{format(c.history, { list: p.history.map((h) => c.status[h.status]).join(' → ') })}</span>}
                        {p.recorded && <span className="hint-text block">{format(c.recorded, { payee: billOf(p.recorded), date: day(p.recorded.scheduledOn) })}</span>}
                      </span>
                      <span className="num entry-amount">{formatMinor(p.amountMinor, p.currency, locale)}</span>
                    </div>
                    {permissions.canPost && p.status === 'confirmed' && !p.recorded && (
                      <RecordConfirmation spaceId={spaceId} confirmation={p} accounts={accounts} locale={locale} m={c} names={m.accountNames} />
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className="card wide-card" aria-labelledby="all-title">
            <h2 id="all-title">{t.listTitle}</h2>
            {o.obligations.length === 0 ? (
              <p className="hint-text">{t.listEmpty}</p>
            ) : (
              <ul className="entries">
                {o.obligations.map((ob) => (
                  <li key={ob.id} id={`ob-${ob.id}`} className="entry-row">
                    <span className="entry-main">
                      <span className="person-name">
                        {ob.payee}
                        <span className="tag">{t.kinds[ob.kind]}</span>
                        {ob.destinationCountry && <span className="tag">{countryName(ob.destinationCountry, locale)}</span>}
                      </span>
                      <span className="hint-text">
                        {cadence(ob)}
                        {' · '}
                        {ob.next
                          ? format(t.next, { date: day(ob.next.dueOn), amount: money(ob.next.amountMinor) })
                          : ob.endsOn
                            ? ob.endsOn < ob.startsOn
                              ? t.cancelledBeforeStart
                              : format(t.ended, { date: day(ob.endsOn) })
                            : ''}
                      </span>
                      {/* US-039: a household bill shared by two or more members, and their shares. */}
                      {ob.shares && ob.shares.length > 1 && (
                        permissions.canPost ? (
                          <SharesEditor spaceId={spaceId} obligationId={ob.id} shares={ob.shares} m={t.shares} />
                        ) : (
                          <span className="hint-text block">
                            {format(t.shares.line, { list: ob.shares.map((s) => `${s.email} ${bpsToPercentText(s.shareBps)}%`).join(' · ') })}
                          </span>
                        )
                      )}
                    </span>
                    <span className="num entry-amount">{money(ob.amountMinor)}</span>
                    {/* US-064: the contract or policy behind it, found by this link. */}
                    <Link href={`/documentos?para=obligation:${ob.id}&nombre=${encodeURIComponent(ob.payee)}`} className="btn btn-ghost btn-small">
                      {t.documentsLink}
                    </Link>
                    {permissions.canPost && ob.cadence !== 'once' && ob.next && (
                      <StopObligation spaceId={spaceId} obligationId={ob.id} label={ob.payee} m={t} />
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>

          {o.settled.length > 0 && (
            <section className="card wide-card" aria-labelledby="settled-title">
              <h2 id="settled-title">{t.settledTitle}</h2>
              <ul className="entries">
                {o.settled.map((i) => (
                  <li key={`${i.obligationId}:${i.scheduledOn}`} className="entry-row">
                    <span className="entry-main">
                      <span className="person-name">{i.payee}</span>
                      <span className="hint-text">
                        {i.state === 'skipped'
                          ? format(t.skipped, { reason: i.skipReason ?? '' })
                          : i.provenance === 'user_reported'
                            ? format(t.paidReported, { date: day(i.paidOn!) })
                            : i.provenance === 'provider_verified'
                              ? format(t.paidVerified, { date: day(i.paidOn!) })
                              : format(t.paidLedger, { date: day(i.paidOn!) })}
                      </span>
                    </span>
                    <span className={`num entry-amount ${i.state === 'skipped' ? 'muted' : ''}`}>{money(i.amountMinor)}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>

        <div className="stack-lg side-stack">
        {prefsRes.ok && <ReminderToggle initial={prefsRes.data.dueReminders} m={t.reminders} />}
        {permissions.canPost && (
          <ObligationForm
            spaceId={spaceId}
            accounts={accounts}
            currency={space.functionalCurrency}
            today={o.asOf}
            locale={locale}
            m={t}
            names={m.accountNames}
          />
        )}
        </div>
      </div>
    </div>
  );
}
