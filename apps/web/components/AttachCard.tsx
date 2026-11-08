'use client';

import type { Locale } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { sendJson } from '@/lib/api';
import { format, type Messages } from '@/lib/i18n';
import { formatMinor } from '@/lib/money';
import { ANCHORS, CARD_ERRORS, type ChargeSlot } from '@/lib/pricing';

type M = Messages['pricing']['card'];

/**
 * US-076 / FR-151: before a card is added, when each charge will land and for how much — on a fortnight,
 * on the days the money arrives. The card itself comes from the payment provider's own form; while the
 * provider is the test one, two clearly marked test cards stand in for it and no money moves.
 */
export function AttachCard({ spaceId, fortnight, currency, locale, provider, m }: { spaceId: string; fortnight: boolean; currency: string; locale: Locale; provider: { provider: string; testMode: boolean; connected: boolean }; m: M }) {
  const day = (iso: string) => new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
  const router = useRouter();
  const [anchor, setAnchor] = useState<(typeof ANCHORS)[number]>('payday');
  const [plan, setPlan] = useState<{ startsOn: string; charges: ChargeSlot[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void fetch(`/v1/spaces/${spaceId}/subscription/schedule?anchor=${anchor}`, { credentials: 'same-origin' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => alive && setPlan(d));
    return () => {
      alive = false;
    };
  }, [anchor, spaceId]);

  async function attach(token: string) {
    setBusy(true);
    setError(null);
    const res = await sendJson('POST', `/v1/spaces/${spaceId}/subscription/payment-method`, { token, ...(fortnight ? { anchor } : {}) });
    setBusy(false);
    if (res.ok) return router.refresh();
    const known = CARD_ERRORS.find((c) => c === res.error.code);
    setError(known ? m.errors[known] : m.errors.generic);
  }

  return (
    <section className="card wide-card" aria-labelledby="card-title">
      <h2 id="card-title">{m.title}</h2>
      {fortnight && (
        <fieldset className="field capture-chips">
          <legend>{m.anchorLabel}</legend>
          <div className="chip-grid">
            {ANCHORS.map((a) => (
              <button key={a} type="button" className={`btn btn-small ${anchor === a ? 'btn-primary' : 'btn-ghost'}`} aria-pressed={anchor === a} onClick={() => setAnchor(a)}>
                {m.anchors[a]}
              </button>
            ))}
          </div>
        </fieldset>
      )}
      {plan && (
        <>
          <h3>{m.whenTitle}</h3>
          <ul className="entries">
            {plan.charges.map((c) => (
              <li key={c.dueOn} className="entry-row">
                <span className="entry-main">
                  <span className="person-name">{day(c.dueOn)}</span>
                  <span className="hint-text">{c.prorated ? format(m.prorated, { until: day(c.periodEnd) }) : format(m.period, { until: day(c.periodEnd) })}</span>
                </span>
                <span className="num entry-amount">{formatMinor(c.amountMinor, currency, locale)}</span>
              </li>
            ))}
          </ul>
          <p className="hint-text">{plan.startsOn > new Date().toISOString().slice(0, 10) ? format(m.first, { date: day(plan.startsOn) }) : m.firstToday}</p>
        </>
      )}
      {!provider.connected ? (
        <p className="notice notice-info">{m.notConnected}</p>
      ) : provider.testMode ? (
        <>
          <p className="notice notice-info">{m.testMode}</p>
          <div className="settle-actions">
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void attach('fake_ok_4242')}>
              {m.testOk}
            </button>
            <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => void attach('fake_decline_0002')}>
              {m.testDecline}
            </button>
          </div>
        </>
      ) : null}
      {error && (
        <p className="notice notice-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
