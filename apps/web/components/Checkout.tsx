'use client';

import { CADENCES, type Cadence, methodsFor, PAYMENT_METHODS, type PaymentMethod } from '@ufe/shared';
import type { Locale } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useState } from 'react';
import { sendJson } from '@/lib/api';
import { format, type Messages } from '@/lib/i18n';
import { formatMinor } from '@/lib/money';
import { CHECKOUT_ERRORS, type Offer } from '@/lib/pricing';

type M = Messages['pricing'];

/**
 * US-075 / FR-152, AC-14.1, AC-14.2: choose a cadence and a way to pay, read what you are agreeing
 * to — the price, every cadence, how it renews, how to cancel — and tick each one. The button only
 * works with all four; the server checks the same, and makes the offer itself.
 */
export function Checkout({ spaceId, locale, m, planName }: { spaceId: string; locale: Locale; m: M; planName: string }) {
  const router = useRouter();
  const ids = { cadence: useId(), method: useId() };
  const [cadence, setCadence] = useState<Cadence>('mensual');
  const [method, setMethod] = useState<PaymentMethod>('card');
  const [offer, setOffer] = useState<Offer | null>(null);
  const [acks, setAcks] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // FR-151: a fortnight is paid by card only — the choice says why, rather than letting it fail later.
  const allowed = methodsFor(cadence);
  useEffect(() => {
    if (!allowed.includes(method)) setMethod('card');
  }, [allowed, method]);

  useEffect(() => {
    let alive = true;
    setOffer(null);
    setAcks({});
    if (!methodsFor(cadence).includes(method)) return;
    void fetch(`/v1/spaces/${spaceId}/subscription/offer?cadence=${cadence}&method=${method}`, { credentials: 'same-origin' })
      .then((r) => (r.ok ? (r.json() as Promise<{ offer: Offer }>) : null))
      .then((d) => alive && setOffer(d?.offer ?? null))
      .catch(() => alive && setError(m.errors.generic));
    return () => {
      alive = false;
    };
  }, [cadence, method, spaceId, m.errors.generic]);

  const money = (minor: string) => (offer ? formatMinor(minor, offer.currency, locale) : '');
  const all = offer ? offer.disclosures.every((d) => acks[d]) : false;

  async function confirm() {
    if (!offer || !all) return;
    setBusy(true);
    setError(null);
    const res = await sendJson('POST', `/v1/spaces/${spaceId}/subscription/checkout`, { offerId: offer.id, acknowledged: offer.disclosures.filter((d) => acks[d]) });
    setBusy(false);
    if (res.ok) return router.refresh();
    const known = CHECKOUT_ERRORS.find((c) => c === res.error.code);
    setError(known ? m.errors[known] : m.errors.generic);
  }

  const disclosure = (key: string, text: string) => (
    <div key={key} className="check-field disclosure">
      <input id={`${ids.cadence}-${key}`} type="checkbox" checked={Boolean(acks[key])} onChange={(e) => setAcks((a) => ({ ...a, [key]: e.target.checked }))} />
      <label htmlFor={`${ids.cadence}-${key}`}>{text}</label>
    </div>
  );

  return (
    <div className="stack-lg">
      <fieldset className="field capture-chips">
        <legend>{m.cadenceLabel}</legend>
        <div className="chip-grid">
          {CADENCES.map((c) => (
            <button key={c} type="button" className={`btn btn-small ${cadence === c ? 'btn-primary' : 'btn-ghost'}`} aria-pressed={cadence === c} onClick={() => setCadence(c)}>
              {m.cadences[c]}
            </button>
          ))}
        </div>
      </fieldset>
      <fieldset className="field capture-chips">
        <legend>{m.methodLabel}</legend>
        <div className="chip-grid">
          {PAYMENT_METHODS.map((p) => (
            <button key={p} type="button" className={`btn btn-small ${method === p ? 'btn-primary' : 'btn-ghost'}`} aria-pressed={method === p} disabled={!allowed.includes(p)} onClick={() => setMethod(p)}>
              {m.methods[p]}
            </button>
          ))}
        </div>
        {cadence === 'quincenal' && <p className="hint-text">{m.fortnightCardOnly}</p>}
      </fieldset>

      {offer && (
        <section className="card wide-card" aria-labelledby="terms-now">
          <h2 id="terms-now">{format(m.agreeTitle, { plan: planName })}</h2>
          {offer.placeholder && <p className="notice notice-info">{m.placeholder}</p>}
          {disclosure('price', format(m.ack.price, { amount: money(offer.amountMinor), every: m.every[offer.cadence], method: m.methods[offer.method].toLowerCase() }))}
          <table className="price-table">
            <tbody>
              {offer.cadences.map((c) => (
                <tr key={c.cadence} className={c.cadence === offer.cadence ? 'chosen' : undefined}>
                  <th scope="row">{m.cadences[c.cadence]}</th>
                  <td className="num">{money(c.amountMinor)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {disclosure('cadences', m.ack.cadences)}
          {disclosure('renewal', format(m.ack.renewal, { every: m.every[offer.cadence] }))}
          {disclosure('cancellation', m.ack.cancellation)}
          {error && (
            <p className="notice notice-error" role="alert">
              {error}
            </p>
          )}
          <button type="button" className="btn btn-primary btn-block" disabled={!all || busy} onClick={() => void confirm()}>
            {busy ? m.confirming : format(m.confirm, { amount: money(offer.amountMinor) })}
          </button>
          {!all && <p className="hint-text">{m.tickAll}</p>}
        </section>
      )}
    </div>
  );
}
