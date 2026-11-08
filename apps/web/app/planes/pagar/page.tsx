import Link from 'next/link';
import { redirect } from 'next/navigation';
import { Checkout } from '@/components/Checkout';
import { format, MESSAGES } from '@/lib/i18n';
import { getLocale } from '@/lib/locale.server';
import { formatMinor } from '@/lib/money';
import type { Subscription } from '@/lib/pricing';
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
        <section className="card wide-card">
          <h2>{t.orderTitle}</h2>
          <p>{format(t.order, { plan: m.plans.names[current.plan], amount: formatMinor(current.amountMinor, current.currency, locale), every: t.every[current.cadence], method: t.methods[current.method].toLowerCase() })}</p>
          {current.status === 'awaiting_payment' && <p className="notice notice-info">{t.awaitingPayment}</p>}
        </section>
      ) : (
        <Checkout spaceId={active.id} locale={locale} m={t} planName={planName} />
      )}
    </div>
  );
}
