'use client';

import type { Locale } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useRef, useState } from 'react';
import { format, type Messages } from '@/lib/i18n';
import { ItbisSelect } from '@/components/ItbisSelect';
import { type ItbisRates, type ItbisTreatment, previewItbis } from '@/lib/itbis';
import { accountName, type LedgerAccount } from '@/lib/ledger';
import type { ItemView } from '@/lib/inventory';
import { formatMinor, minorToInput, parseAmountToMinor } from '@/lib/money';
import { type CustomerView, lineAmount, parseQuantity, quantityText } from '@/lib/sales';

type M = Messages['sales'];
interface Line {
  description: string;
  quantity: string;
  price: string;
  /** US-047: the item sold, when picked from the inventory. */
  itemId?: string;
  /** Quick win: the line's ITBIS treatment; '' is none. */
  itbis: ItbisTreatment | '';
}

/**
 * US-041 / FR-085: a sale, cash or credit. Cash brings money in now; credit is an invoice — revenue
 * and a receivable, no money yet. The form shows the total the API will post, line by line.
 */
export function SaleForm({
  spaceId,
  customers,
  money,
  currency,
  today,
  locale,
  m,
  names,
  items = [],
  itbisRates,
  mi,
}: {
  spaceId: string;
  customers: CustomerView[];
  /** US-047: what can be picked from the inventory; a tracked item's cost leaves stock with the sale. */
  items?: ItemView[];
  /** Where cash from a sale can come in: cash and bank accounts. */
  money: LedgerAccount[];
  currency: string;
  today: string;
  locale: Locale;
  m: M;
  names: Messages['accountNames'];
  /** Quick win: today's ITBIS rates from the rule set, for the preview; null when none may calculate. */
  itbisRates: ItbisRates | null;
  mi: Messages['itbis'];
}) {
  const router = useRouter();
  const f = m.form;
  const ids = { kind: useId(), customer: useId(), money: useId(), date: useId(), due: useId(), reference: useId(), item: useId() };
  const pickable = items.filter((i) => !i.archived);
  const live = customers.filter((c) => !c.archived);
  const [kind, setKind] = useState<'cash' | 'credit'>('cash');
  const [customer, setCustomer] = useState(live[0]?.id ?? '');
  const [moneyAccount, setMoneyAccount] = useState(money.find((a) => a.moneyKind === 'cash')?.id ?? money[0]?.id ?? '');
  const [date, setDate] = useState(today);
  const [due, setDue] = useState('');
  const [reference, setReference] = useState('');
  const [lines, setLines] = useState<Line[]>([{ description: '', quantity: '1', price: '', itbis: '' }]);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef<string | null>(null);
  const fmt = (minor: bigint) => formatMinor(minor.toString(), currency, locale);

  const parsed = lines.map((l) => {
    const q = parseQuantity(l.quantity);
    const p = l.price.trim() === '0' ? '0' : parseAmountToMinor(l.price, locale, currency);
    return { q, p, amount: q !== null && p !== null ? lineAmount(q, BigInt(p)) : null };
  });
  const net = parsed.reduce((s, l) => s + (l.amount ?? 0n), 0n);
  const tax = parsed.reduce((s, l, i) => s + (l.amount === null ? 0n : previewItbis(l.amount, lines[i]!.itbis, itbisRates)), 0n);
  const total = net + tax;
  const set = (i: number, patch: Partial<Line>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(null);
    if (lines.some((l) => !l.description.trim())) return setMessage({ ok: false, text: f.errors.description });
    if (parsed.some((l) => l.q === null)) return setMessage({ ok: false, text: f.errors.quantity });
    if (parsed.some((l) => l.p === null)) return setMessage({ ok: false, text: f.errors.price });
    if (net <= 0n) return setMessage({ ok: false, text: f.errors.total });
    if (kind === 'credit' && !customer) return setMessage({ ok: false, text: f.errors.customer });
    key.current ??= crypto.randomUUID();
    setBusy(true);
    const res = await fetch(`/v1/spaces/${spaceId}/sales`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key.current },
      credentials: 'same-origin',
      body: JSON.stringify({
        kind,
        soldOn: date,
        ...(kind === 'credit' ? { customerId: customer, ...(due ? { dueOn: due } : {}) } : { moneyAccountId: moneyAccount }),
        ...(reference.trim() ? { reference: reference.trim() } : {}),
        lines: lines.map((l, i) => ({ description: l.description.trim(), quantity: quantityText(parsed[i]!.q!), unitPriceMinor: parsed[i]!.p!, ...(l.itemId ? { itemId: l.itemId } : {}), ...(l.itbis ? { itbis: l.itbis } : {}) })),
      }),
    }).catch(() => null);
    setBusy(false);
    key.current = null;
    if (res?.ok) {
      const sale = ((await res.json()) as { sale: { reference: string; totalMinor: string } }).sale;
      setMessage({ ok: true, text: format(kind === 'credit' ? f.savedCredit : f.savedCash, { reference: sale.reference, amount: fmt(BigInt(sale.totalMinor)) }) });
      setLines([{ description: '', quantity: '1', price: '', itbis: '' }]);
      setReference('');
      setDue('');
      return router.refresh();
    }
    const error = ((await res?.json().catch(() => null)) as { error?: { code?: string; details?: { name?: string; onHand?: string } } } | null)?.error;
    if (error?.code === 'insufficient_stock') {
      return setMessage({ ok: false, text: format(f.errors.insufficient_stock, { name: error.details?.name ?? '', quantity: error.details?.onHand ?? '0' }) });
    }
    const code = error?.code;
    const itbisError = code && code in mi ? (mi as unknown as Record<string, string>)[code] : undefined;
    setMessage({ ok: false, text: itbisError || (code && f.errors[code as keyof typeof f.errors]) || f.errors.generic });
  }

  return (
    <form className="card" onSubmit={onSubmit} noValidate aria-labelledby="sale-form-title">
      <h2 id="sale-form-title">{f.title}</h2>
      <div role="status">{message && <div className={`notice ${message.ok ? 'notice-ok' : 'notice-error'}`}>{message.text}</div>}</div>
      <fieldset className="segmented">
        <legend className="visually-hidden">{f.kind}</legend>
        {(['cash', 'credit'] as const).map((k) => (
          <span key={k}>
            <input id={`${ids.kind}-${k}`} type="radio" name="sale-kind" checked={kind === k} onChange={() => setKind(k)} />
            <label htmlFor={`${ids.kind}-${k}`}>{f.kinds[k]}</label>
          </span>
        ))}
      </fieldset>
      <p className="hint-text">{f.help[kind]}</p>
      {kind === 'credit' &&
        (live.length === 0 ? (
          <p className="notice notice-error">{f.noCustomers}</p>
        ) : (
          <div className="field">
            <label htmlFor={ids.customer}>{f.customer}</label>
            <div className="input-row">
              <select id={ids.customer} value={customer} onChange={(e) => setCustomer(e.target.value)}>
                {live.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
        ))}
      <div className="field-row">
        <div className="field">
          <label htmlFor={ids.date}>{f.date}</label>
          <div className="input-row">
            <input id={ids.date} type="date" max={today} value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
        </div>
        {kind === 'credit' ? (
          <div className="field">
            <label htmlFor={ids.due}>{f.due}</label>
            <div className="input-row">
              <input id={ids.due} type="date" min={date} value={due} onChange={(e) => setDue(e.target.value)} aria-describedby={`${ids.due}-help`} />
            </div>
            <span id={`${ids.due}-help`} className="hint-text">
              {format(f.dueHelp, { days: String(live.find((c) => c.id === customer)?.creditTermsDays ?? 30) })}
            </span>
          </div>
        ) : (
          <div className="field">
            <label htmlFor={ids.money}>{f.money}</label>
            <div className="input-row">
              <select id={ids.money} value={moneyAccount} onChange={(e) => setMoneyAccount(e.target.value)}>
                {money.map((a) => (
                  <option key={a.id} value={a.id}>
                    {accountName(a, names)}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}
      </div>
      {pickable.length > 0 && (
        <div className="field">
          <label htmlFor={ids.item}>{f.pickItem}</label>
          <div className="input-row">
            <select
              id={ids.item}
              value=""
              onChange={(e) => {
                const item = pickable.find((x) => x.id === e.target.value);
                if (!item) return;
                const line: Line = { description: item.name, quantity: '1', price: item.priceMinor === '0' ? '' : minorToInput(item.priceMinor, locale, currency), itemId: item.id, itbis: '' };
                const blank = lines.length === 1 && !lines[0]!.description.trim() && !lines[0]!.price.trim();
                setLines(blank ? [line] : [...lines, line]);
              }}
            >
              <option value="">{f.pickItemNone}</option>
              {pickable.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.kind === 'tracked' ? format(f.itemStock, { name: x.name, quantity: x.onHandQuantity ?? '0', unit: x.unit }) : x.name}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}
      <fieldset className="sale-lines">
        <legend>{f.lines}</legend>
        {lines.map((l, i) => (
          <div key={i} className="sale-line">
            <input aria-label={format(f.lineDescription, { n: String(i + 1) })} placeholder={f.descriptionHint} maxLength={120} value={l.description} onChange={(e) => set(i, { description: e.target.value })} />
            <input aria-label={format(f.lineQuantity, { n: String(i + 1) })} inputMode="decimal" className="num" value={l.quantity} onChange={(e) => set(i, { quantity: e.target.value })} />
            <input aria-label={format(f.linePrice, { n: String(i + 1) })} inputMode="decimal" className="num" placeholder="0.00" value={l.price} onChange={(e) => set(i, { price: e.target.value })} />
            <span className="num sale-line-amount">{parsed[i]!.amount !== null ? fmt(parsed[i]!.amount!) : '—'}</span>
            {lines.length > 1 && (
              <button type="button" className="btn btn-ghost btn-small" onClick={() => setLines(lines.filter((_, j) => j !== i))} aria-label={format(f.removeLine, { n: String(i + 1) })}>
                ×
              </button>
            )}
            <ItbisSelect value={l.itbis} onChange={(v) => set(i, { itbis: v })} line={i + 1} rates={itbisRates} locale={locale} m={mi} />
          </div>
        ))}
        <button type="button" className="btn btn-ghost btn-small" onClick={() => setLines([...lines, { description: '', quantity: '1', price: '', itbis: '' }])}>
          {f.addLine}
        </button>
      </fieldset>
      {tax > 0n && (
        <div className="sale-subtotals">
          <div>
            <span>{mi.subtotal}</span> <span className="num">{fmt(net)}</span>
          </div>
          <div>
            <span>{mi.tax}</span> <span className="num">{fmt(tax)}</span>
          </div>
        </div>
      )}
      <p className="sale-total">
        <span>{f.total}</span> <span className="num">{fmt(total)}</span>
      </p>
      <p className="hint-text">{itbisRates ? mi.rulesNote : mi.noRates}</p>
      <div className="field">
        <label htmlFor={ids.reference}>{f.reference}</label>
        <div className="input-row">
          <input id={ids.reference} maxLength={40} autoComplete="off" value={reference} onChange={(e) => setReference(e.target.value)} placeholder={f.referenceHint} />
        </div>
      </div>
      <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
        {busy ? f.submitting : f.submit[kind]}
      </button>
    </form>
  );
}
