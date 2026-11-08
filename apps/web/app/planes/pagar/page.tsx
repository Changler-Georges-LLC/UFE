import Link from 'next/link';
import { redirect } from 'next/navigation';
import { AttachCard } from '@/components/AttachCard';
import { Checkout } from '@/components/Checkout';
import { format, MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import type { ChargeSlot, Subscription } from '@/lib/pricing';
import { apiGet, getCurrentSession, getSpaces } from '@/lib/session.server';

/** US-075: buying this space's plan — after seeing, and accepting, everything about it. The owner's choice. */
export default async function PayPage() {
  const session = await getCurrentSession();
  if (!session) redirect('/entrar?siguiente=/planes/pagar');
  const locale = await getLocale();
  const m = MESSAGES[locale];
  const t = m.pricing;
  const active = (await getSpaces()).find((s) => s.isActive);
  if (!active) redirect('/inicio');
  const plan = active.kind === 'personal' ? 'personal' : active.kind === 'household' ? 'hogar' : 'negocio';
  const planName = m.plans.names[plan];
  const spaceName = active.kind === 'personal' ? m.spaceKinds.personal : `${m.spaceKinds[active.kind]} · ${active.name ?? ''}`;
  const sub = active.role === 'owner' ? await apiGet<{ subscription: Subscription | null }>(`/v1/spaces/${active.id}/subscription`) : null;
  const current = sub?.ok ? sub.data.subscription : null;
  const open = current && ['awaiting_payment', 'active', 'past_due'].includes(current.status);
  const [providerRes, chargesRes] = open
    ? await Promise.all([apiGet<{ provider: string; testMode: boolean; connected: boolean }>('/v1/billing/provider'), apiGet<{ charges: ChargeSlot[] }>(`/v1/spaces/${active.id}/subscription/charges`)])
    : [null, null];
  const provider = providerRes?.ok ? providerRes.data : null;
  const history = chargesRes?.ok ? chargesRes.data.charges : [];
  const tag = locale === 'es' ? 'es-DO' : locale;
  const day = (iso: string) => new Intl.DateTimeFormat(tag, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));

  return (
    <div className="dash">
      <div className="page-head">
        <Link href="/planes" className="back-link">
          {t.backToPrices}
        </Link>
        <h1>{format(t.payTitle, { plan: planName })}</h1>
        <p className="hint-text">{format(t.forSpace, { space: spaceName })}</p>
      </div>
      {active.role !== 'owner' ? (
        <p className="notice notice-info">{t.ownerOnly}</p>
      ) : open ? (
        <div className="stack-lg">
          <section className="card wide-card">
            <h2>{t.orderTitle}</h2>
            <p>{format(t.order, { plan: m.plans.names[current.plan], amount: formatMinor(current.amountMinor, current.currency, locale), every: t.every[current.cadence], method: t.methods[current.method].toLowerCase() })}</p>
            {current.card && <p className="hint-text">{format(t.card.onFile, { brand: current.card.brand, last4: current.card.last4 })}</p>}
            {current.paidThrough && <p className="hint-text">{format(t.card.paidThrough, { date: day(current.paidThrough) })}</p>}
            {current.status === 'past_due' && <p className="notice notice-error">{t.card.pastDue}</p>}
            {current.status === 'awaiting_payment' && current.method === 'transfer' && <p className="notice notice-info">{t.awaitingPayment}</p>}
          </section>
          {current.status === 'awaiting_payment' && current.method === 'card' && provider && (
            <AttachCard spaceId={active.id} fortnight={current.cadence === 'quincenal'} currency={current.currency} locale={locale} provider={provider} m={t.card} />
          )}
          {history.length > 0 && (
            <section className="card wide-card" aria-labelledby="charges-title">
              <h2 id="charges-title">{t.card.historyTitle}</h2>
              <ul className="entries">
                {history.map((c) => (
                  <li key={c.dueOn} className="entry-row">
                    <span className="entry-main">
                      <span className="person-name">{day(c.dueOn)}</span>
                      <span className="hint-text">{t.card.statuses[c.status ?? 'pending']}</span>
                    </span>
                    <span className="num entry-amount">{formatMinor(c.amountMinor, current.currency, locale)}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      ) : (
        <Checkout spaceId={active.id} locale={locale} m={t} planName={planName} />
      )}
    </div>
  );
}
