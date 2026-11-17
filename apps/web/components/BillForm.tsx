'use client';

import type { Locale } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useRef, useState } from 'react';
import { format, type Messages } from '@/lib/i18n';
import { ItbisSelect } from '@/components/ItbisSelect';
import { type ItbisRates, type ItbisTreatment, previewItbis } from '@/lib/itbis';
import { accountName, type LedgerAccount } from '@/lib/ledger';
import type { ItemView } from '@/lib/inventory';
import { formatMinor, parseAmountToMinor } from '@/lib/money';
import { parseQuantity, quantityText } from '@/lib/sales';
import type { SupplierView } from '@/lib/purchases';

type M = Messages['purchases'];
interface Line {
  description: string;
  amount: string;
  account: string;
  /** US-047 / RCP-21: stock bought — goes to inventory, with its quantity, instead of an expense. */
  itemId?: string;
  quantity?: string;
  /** Quick win: the line's ITBIS treatment; '' is none. */
  itbis: ItbisTreatment | '';
}

/** US-044 / FR-089: a supplier's bill — the expense now, a payable until it is paid. */
export function BillForm({
  spaceId,
  suppliers,
  categories,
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
  suppliers: SupplierView[];
  /** US-047: tracked items that can be bought on this bill. */
  items?: ItemView[];
  categories: LedgerAccount[];
  currency: string;
  today: string;
  locale: Locale;
  m: M;
  names: Messages['accountNames'];
  itbisRates: ItbisRates | null;
  mi: Messages['itbis'];
}) {
  const router = useRouter();
  const f = m.form;
  const ids = { supplier: useId(), reference: useId(), date: useId(), due: useId(), item: useId() };
  const stocked = items.filter((i) => i.kind === 'tracked' && !i.archived);
  const live = suppliers.filter((s) => !s.archived);
  const firstCategory = categories.find((c) => c.templateKey === 'cost_of_sales')?.id ?? categories[0]?.id ?? '';
  const [supplier, setSupplier] = useState(live[0]?.id ?? '');
  const [reference, setReference] = useState('');
  const [date, setDate] = useState(today);
  const [due, setDue] = useState('');
  const [lines, setLines] = useState<Line[]>([{ description: '', amount: '', account: firstCategory, itbis: '' }]);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef<string | null>(null);
  const parsed = lines.map((l) => parseAmountToMinor(l.amount, locale, currency));
  const net = parsed.reduce((s, a) => s + (a ? BigInt(a) : 0n), 0n);
  const tax = parsed.reduce((s, a, i) => s + (a ? previewItbis(BigInt(a), lines[i]!.itbis, itbisRates) : 0n), 0n);
  const total = net + tax;
  const set = (i: number, patch: Partial<Line>) => setLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(null);
    if (!supplier) return setMessage({ ok: false, text: f.errors.supplier });
    if (lines.some((l) => !l.description.trim())) return setMessage({ ok: false, text: f.errors.description });
    if (parsed.some((a) => !a)) return setMessage({ ok: false, text: f.errors.amount });
    if (lines.some((l) => l.itemId && parseQuantity(l.quantity ?? '') === null)) return setMessage({ ok: false, text: f.errors.quantity });
    key.current ??= crypto.randomUUID();
    setBusy(true);
    const res = await fetch(`/v1/spaces/${spaceId}/bills`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key.current },
      credentials: 'same-origin',
      body: JSON.stringify({
        supplierId: supplier,
        billedOn: date,
        ...(due ? { dueOn: due } : {}),
        ...(reference.trim() ? { reference: reference.trim() } : {}),
        lines: lines.map((l, i) =>
          l.itemId
            ? { description: l.description.trim(), amountMinor: parsed[i], itemId: l.itemId, quantity: quantityText(parseQuantity(l.quantity ?? '')!), ...(l.itbis ? { itbis: l.itbis } : {}) }
            : { description: l.description.trim(), amountMinor: parsed[i], expenseAccountId: l.account, ...(l.itbis ? { itbis: l.itbis } : {}) },
        ),
      }),
    }).catch(() => null);
    setBusy(false);
    key.current = null;
    if (res?.ok) {
      setMessage({ ok: true, text: format(f.saved, { amount: formatMinor(total.toString(), currency, locale) }) });
      setLines([{ description: '', amount: '', account: firstCategory, itbis: '' }]);
      setReference('');
      setDue('');
      return router.refresh();
    }
    const code = ((await res?.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code;
    const itbisError = code && code in mi ? (mi as unknown as Record<string, string>)[code] : undefined;
    setMessage({ ok: false, text: itbisError || (code && f.errors[code as keyof typeof f.errors]) || f.errors.generic });
  }

  return (
    <form className="card" onSubmit={onSubmit} noValidate aria-labelledby="bill-form-title">
      <h2 id="bill-form-title">{f.title}</h2>
      <p className="hint-text">{f.lead}</p>
      <div role="status">{message && <div className={`notice ${message.ok ? 'notice-ok' : 'notice-error'}`}>{message.text}</div>}</div>
      {live.length === 0 ? (
        <p className="notice notice-error">{f.noSuppliers}</p>
      ) : (
        <div className="field">
          <label htmlFor={ids.supplier}>{f.supplier}</label>
          <div className="input-row">
            <select id={ids.supplier} value={supplier} onChange={(e) => setSupplier(e.target.value)}>
              {live.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}
      <div className="field-row">
        <div className="field">
          <label htmlFor={ids.date}>{f.date}</label>
          <div className="input-row">
            <input id={ids.date} type="date" max={today} value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label htmlFor={ids.due}>{f.due}</label>
          <div className="input-row">
            <input id={ids.due} type="date" min={date} value={due} onChange={(e) => setDue(e.target.value)} aria-describedby={`${ids.due}-help`} />
          </div>
          <span id={`${ids.due}-help`} className="hint-text">
            {format(f.dueHelp, { days: String(live.find((s) => s.id === supplier)?.paymentTermsDays ?? 30) })}
          </span>
        </div>
      </div>
      {stocked.length > 0 && (
        <div className="field">
          <label htmlFor={ids.item}>{f.pickItem}</label>
          <div className="input-row">
            <select
              id={ids.item}
              value=""
              onChange={(e) => {
                const item = stocked.find((x) => x.id === e.target.value);
                if (!item) return;
                const line: Line = { description: item.name, amount: '', account: firstCategory, itemId: item.id, quantity: '1', itbis: '' };
                const blank = lines.length === 1 && !lines[0]!.description.trim() && !lines[0]!.amount.trim();
                setLines(blank ? [line] : [...lines, line]);
              }}
            >
              <option value="">{f.pickItemNone}</option>
              {stocked.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </select>
          </div>
          <span className="hint-text">{f.pickItemHelp}</span>
        </div>
      )}
      <fieldset className="sale-lines">
        <legend>{f.lines}</legend>
        {lines.map((l, i) => (
          <div key={i} className="bill-line">
            <input aria-label={format(f.lineDescription, { n: String(i + 1) })} placeholder={f.descriptionHint} maxLength={120} value={l.description} onChange={(e) => set(i, { description: e.target.value })} />
            <input aria-label={format(f.lineAmount, { n: String(i + 1) })} inputMode="decimal" className="num" placeholder="0.00" value={l.amount} onChange={(e) => set(i, { amount: e.target.value })} />
            {l.itemId ? (
              <input
                aria-label={format(f.lineQuantity, { n: String(i + 1) })}
                placeholder={format(f.quantityHint, { unit: stocked.find((x) => x.id === l.itemId)?.unit ?? '' })}
                inputMode="decimal"
                className="num"
                value={l.quantity ?? ''}
                onChange={(e) => set(i, { quantity: e.target.value })}
              />
            ) : (
              <select aria-label={format(f.lineCategory, { n: String(i + 1) })} value={l.account} onChange={(e) => set(i, { account: e.target.value })}>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {accountName(c, names)}
                  </option>
                ))}
              </select>
            )}
            {lines.length > 1 && (
              <button type="button" className="btn btn-ghost btn-small" onClick={() => setLines(lines.filter((_, j) => j !== i))} aria-label={format(f.removeLine, { n: String(i + 1) })}>
                ×
              </button>
            )}
            <ItbisSelect value={l.itbis} onChange={(v) => set(i, { itbis: v })} line={i + 1} rates={itbisRates} locale={locale} m={mi} />
          </div>
        ))}
        <button type="button" className="btn btn-ghost btn-small" onClick={() => setLines([...lines, { description: '', amount: '', account: firstCategory, itbis: '' }])}>
          {f.addLine}
        </button>
      </fieldset>
      {tax > 0n && (
        <div className="sale-subtotals">
          <div>
            <span>{mi.subtotal}</span> <span className="num">{formatMinor(net.toString(), currency, locale)}</span>
          </div>
          <div>
            <span>{mi.tax}</span> <span className="num">{formatMinor(tax.toString(), currency, locale)}</span>
          </div>
        </div>
      )}
      <p className="sale-total">
        <span>{f.total}</span> <span className="num">{formatMinor(total.toString(), currency, locale)}</span>
      </p>
      <p className="hint-text">{itbisRates ? mi.rulesNote : mi.noRates}</p>
      <div className="field">
        <label htmlFor={ids.reference}>{f.reference}</label>
        <div className="input-row">
          <input id={ids.reference} maxLength={40} autoComplete="off" value={reference} onChange={(e) => setReference(e.target.value)} placeholder={f.referenceHint} />
        </div>
      </div>
      <button type="submit" className="btn btn-primary btn-block" disabled={busy || live.length === 0}>
        {busy ? f.submitting : f.submit}
      </button>
    </form>
  );
}
