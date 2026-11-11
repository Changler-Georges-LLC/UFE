'use client';

import { LANDED_COST_BASES, type LandedCostBasis, type Locale } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useRef, useState } from 'react';
import { format, type Messages } from '@/lib/i18n';
import { type PurchaseView, previewShares, quantityMilli } from '@/lib/landed-cost';
import { accountName, type LedgerAccount } from '@/lib/ledger';
import { formatMinor, parseAmountToMinor } from '@/lib/money';

type M = Messages['landedCost'];

/**
 * FR-284, AC-28.2: freight, duty and the rest spread over the goods they brought in, by value or quantity.
 * The split is shown before it is saved, worked out by the same largest-remainder rule the server uses.
 */
export function LandedCostForm({
  spaceId,
  purchases,
  money,
  currency,
  locale,
  today,
  m,
  names,
}: {
  spaceId: string;
  purchases: PurchaseView[];
  money: LedgerAccount[];
  currency: string;
  locale: Locale;
  today: string;
  m: M;
  names: Messages['accountNames'];
}) {
  const router = useRouter();
  const id = useId();
  const eligible = purchases.filter((p) => p.eligible);
  const defaultAccount = money.find((a) => a.moneyKind === 'bank')?.id ?? money[0]?.id ?? '';
  const [landedOn, setLandedOn] = useState(today);
  const [reference, setReference] = useState('');
  const [basis, setBasis] = useState<LandedCostBasis>('value');
  const [chosen, setChosen] = useState<string[]>([]);
  const [charges, setCharges] = useState([{ description: '', amount: '', moneyAccountId: defaultAccount }]);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef<string | null>(null);
  const money$ = (minor: bigint | string) => formatMinor(minor.toString(), currency, locale);

  const parsed = charges.map((c) => (c.amount.trim() ? parseAmountToMinor(c.amount, locale, currency) : null));
  const total = parsed.every((p) => p) ? parsed.reduce((s, p) => s + BigInt(p!), 0n) : null;
  const picked = eligible.filter((p) => chosen.includes(p.id));
  const shares = total && picked.length ? previewShares(total, picked.map((p) => (basis === 'value' ? BigInt(p.valueMinor) : quantityMilli(p.quantity)))) : null;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!total) return setMessage({ ok: false, text: m.form.amountInvalid });
    key.current ??= crypto.randomUUID();
    setBusy(true);
    const res = await fetch(`/v1/spaces/${spaceId}/landed-costs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key.current },
      credentials: 'same-origin',
      body: JSON.stringify({
        landedOn,
        ...(reference.trim() ? { reference: reference.trim() } : {}),
        basis,
        purchaseIds: picked.map((p) => p.id),
        charges: charges.map((c, i) => ({ description: c.description, amountMinor: parsed[i], moneyAccountId: c.moneyAccountId })),
      }),
    }).catch(() => null);
    setBusy(false);
    if (!res?.ok) {
      const code = ((await res?.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code;
      return setMessage({ ok: false, text: m.errors[(code && code in m.errors ? code : 'generic') as keyof M['errors']] });
    }
    key.current = null;
    setMessage({ ok: true, text: m.form.done });
    setChosen([]);
    setReference('');
    setCharges([{ description: '', amount: '', moneyAccountId: defaultAccount }]);
    router.refresh();
  }

  return (
    <form className="card wide-card stack" onSubmit={submit} aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{m.form.title}</h2>
      <div role="status">{message && <div className={`notice ${message.ok ? 'notice-ok' : 'notice-error'}`}>{message.text}</div>}</div>
      <div className="field">
        <label htmlFor={`${id}-date`}>{m.form.date}</label>
        <div className="input-row">
          <input id={`${id}-date`} type="date" required max={today} value={landedOn} onChange={(e) => setLandedOn(e.target.value)} />
        </div>
      </div>
      <div className="field">
        <label htmlFor={`${id}-ref`}>{m.form.reference}</label>
        <div className="input-row">
          <input id={`${id}-ref`} maxLength={80} value={reference} placeholder={m.form.referenceHint} onChange={(e) => setReference(e.target.value)} />
        </div>
      </div>
      <div className="field">
        <label htmlFor={`${id}-basis`}>{m.form.basis}</label>
        <div className="input-row">
          <select id={`${id}-basis`} value={basis} onChange={(e) => setBasis(e.target.value as LandedCostBasis)}>
            {LANDED_COST_BASES.map((b) => (
              <option key={b} value={b}>
                {m.bases[b]}
              </option>
            ))}
          </select>
        </div>
      </div>
      <fieldset className="sharing-members">
        <legend>{m.form.purchases}</legend>
        {eligible.map((p) => (
          <label key={p.id} className="check-field">
            <input type="checkbox" checked={chosen.includes(p.id)} onChange={(e) => setChosen(e.target.checked ? [...chosen, p.id] : chosen.filter((x) => x !== p.id))} />
            <span>
              {format(m.purchase, { item: p.itemName, quantity: p.quantity, unit: p.unit, date: p.movedOn })} · {money$(p.valueMinor)}
            </span>
          </label>
        ))}
      </fieldset>
      <fieldset className="sharing-members stack">
        <legend>{m.form.charges}</legend>
        {charges.map((c, i) => (
          <div key={i} className="stack">
            <div className="field">
              <label htmlFor={`${id}-d${i}`}>{m.form.description}</label>
              <div className="input-row">
                <input id={`${id}-d${i}`} required maxLength={120} value={c.description} onChange={(e) => setCharges(charges.map((x, j) => (j === i ? { ...x, description: e.target.value } : x)))} />
              </div>
            </div>
            <div className="field">
              <label htmlFor={`${id}-a${i}`}>{m.form.amount}</label>
              <div className="input-row">
                <input id={`${id}-a${i}`} inputMode="decimal" required value={c.amount} onChange={(e) => setCharges(charges.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)))} />
              </div>
            </div>
            <div className="field">
              <label htmlFor={`${id}-m${i}`}>{m.form.account}</label>
              <div className="input-row">
                <select id={`${id}-m${i}`} value={c.moneyAccountId} onChange={(e) => setCharges(charges.map((x, j) => (j === i ? { ...x, moneyAccountId: e.target.value } : x)))}>
                  {money.map((a) => (
                    <option key={a.id} value={a.id}>
                      {accountName(a, names)}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            {charges.length > 1 && (
              <button type="button" className="btn btn-ghost btn-small" onClick={() => setCharges(charges.filter((_, j) => j !== i))}>
                {m.form.removeCharge}
              </button>
            )}
          </div>
        ))}
        <button type="button" className="btn btn-ghost btn-small" onClick={() => setCharges([...charges, { description: '', amount: '', moneyAccountId: defaultAccount }])}>
          {m.form.addCharge}
        </button>
      </fieldset>
      {/* AC-28.2: the split, before it is saved — summing exactly to the charges. */}
      {shares && total && (
        <div className="notice notice-info">
          <p>{format(m.form.preview, { total: money$(total) })}</p>
          <ul className="draft-lines">
            {picked.map((p, i) => (
              <li key={p.id}>{format(m.form.previewShare, { item: p.itemName, amount: money$(shares[i]!) })}</li>
            ))}
          </ul>
        </div>
      )}
      <button type="submit" className="btn btn-primary" disabled={busy || picked.length === 0 || !total}>
        {busy ? m.form.busy : m.form.submit}
      </button>
    </form>
  );
}
