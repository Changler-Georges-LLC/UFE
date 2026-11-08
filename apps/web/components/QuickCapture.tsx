'use client';

import type { Locale } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import { defaultPayer, payerKey, QUICK_CATEGORIES } from '@/lib/capture';
import { format, type Messages } from '@/lib/i18n';
import { accountName, type LedgerAccount } from '@/lib/ledger';
import { formatMinor, parseAmountToMinor } from '@/lib/money';
import { RECEIPT_TYPES, receiptProblem, type SpendView, uploadReceipt } from '@/lib/spending';
import { QUEUE_CHANGED } from '@/components/OfflinePanel';
import { deviceQueue, type SpendBody } from '@/lib/offline';

type M = Messages['capture'];

const remembered = (spaceId: string): string | null => {
  try {
    return window.localStorage.getItem(payerKey(spaceId));
  } catch {
    return null;
  }
};

/**
 * US-069 / FR-139: a spend in seconds — the amount, one tap for what it was, save. What it was paid
 * with is already chosen (the last one used here), the date is today, and the receipt is a photo away.
 * Everything else waits under "more".
 */
export function QuickCapture({
  spaceId,
  currency,
  locale,
  today,
  categories,
  payers,
  recent,
  m,
  names,
}: {
  spaceId: string;
  currency: string;
  locale: Locale;
  today: string;
  /** Already ranked: the ones used most come first. */
  categories: LedgerAccount[];
  payers: LedgerAccount[];
  recent: Pick<SpendView, 'paymentAccountId'>[];
  m: M;
  names: Messages['accountNames'];
}) {
  const router = useRouter();
  const ids = { amount: useId(), other: useId(), payer: useId(), payee: useId(), date: useId(), note: useId(), photo: useId() };
  const amountInput = useRef<HTMLInputElement>(null);
  const photoInput = useRef<HTMLInputElement>(null);
  const [amount, setAmount] = useState('');
  const [category, setCategory] = useState('');
  const [payer, setPayer] = useState(() => defaultPayer(payers, null, recent));
  const [payee, setPayee] = useState('');
  const [date, setDate] = useState(today);
  const [note, setNote] = useState('');
  const [photo, setPhoto] = useState<File | null>(null);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<{ text: string; warn: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  // One key per spend: a retry after a lost answer posts it once, never twice.
  const key = useRef<string | null>(null);

  // The last account paid with on this device is only known in the browser.
  useEffect(() => {
    setPayer(defaultPayer(payers, remembered(spaceId), recent));
  }, [payers, recent, spaceId]);

  const quick = categories.slice(0, QUICK_CATEGORIES);
  const others = categories.slice(QUICK_CATEGORIES);
  const amountMinor = parseAmountToMinor(amount, locale, currency);
  const name = (a: LedgerAccount) => accountName(a, names);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSaved(null);
    if (!amountMinor) return setError(m.errors.amount);
    if (!category) return setError(m.errors.category);
    if (!payer) return setError(m.errors.payer);
    if (photo && receiptProblem(photo)) return setError(receiptProblem(photo) === 'size' ? m.errors.photoSize : m.errors.photoType);
    key.current ??= crypto.randomUUID();
    setBusy(true);
    const body: SpendBody = {
      ...(payee.trim() ? { payee: payee.trim() } : {}),
      spentOn: date,
      paymentAccountId: payer,
      totalMinor: amountMinor,
      lines: [{ categoryAccountId: category, weight: 1 }],
      ...(note.trim() ? { note: note.trim() } : {}),
    };
    const res = navigator.onLine
      ? await fetch(`/v1/spaces/${spaceId}/spending`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'idempotency-key': key.current },
          credentials: 'same-origin',
          body: JSON.stringify(body),
        }).catch(() => null)
      : null;
    if (!res) {
      // US-073 / FR-144: no connection (or no answer) — kept on this device under the same key, sent once when it is back.
      const queue = deviceQueue();
      if (queue) {
        const cat = categories.find((c) => c.id === category);
        const acc = payers.find((p) => p.id === payer);
        await queue.add(spaceId, key.current, body, { amount: formatMinor(amountMinor, currency, locale), category: cat ? name(cat) : '', account: acc ? name(acc) : '' });
        key.current = null;
        setBusy(false);
        setSaved({ text: photo ? m.offline.keptNoPhoto : m.offline.kept, warn: true });
        setAmount('');
        setCategory('');
        setPayee('');
        setNote('');
        setPhoto(null);
        if (photoInput.current) photoInput.current.value = '';
        amountInput.current?.focus();
        window.dispatchEvent(new Event(QUEUE_CHANGED));
        return;
      }
      setBusy(false);
      // Nothing answered and nowhere to keep it: the same key goes with the next try, so it cannot be saved twice.
      return setError(m.errors.network);
    }
    if (!res.ok) {
      setBusy(false);
      if (res.status === 401) return router.replace('/entrar');
      return setError(m.errors.generic);
    }
    key.current = null;
    const { spend } = (await res.json()) as { spend: { id: string } };
    const photoOk = photo ? (await uploadReceipt(spaceId, spend.id, photo)) === 'ok' : true;
    setBusy(false);
    try {
      window.localStorage.setItem(payerKey(spaceId), payer);
    } catch {
      // Private mode: the default is simply not remembered.
    }
    const category_ = categories.find((c) => c.id === category);
    setSaved({
      text: photoOk ? format(m.saved, { amount: formatMinor(amountMinor, currency, locale), category: category_ ? name(category_) : '' }) : m.savedNoPhoto,
      warn: !photoOk,
    });
    // Ready for the next one: same account, same day; a fresh amount and choice.
    setAmount('');
    setCategory('');
    setPayee('');
    setNote('');
    setPhoto(null);
    if (photoInput.current) photoInput.current.value = '';
    amountInput.current?.focus();
    router.refresh();
  }

  return (
    <form className="card wide-card capture" onSubmit={onSubmit} noValidate aria-labelledby="capture-title">
      <h2 id="capture-title" className="visually-hidden">
        {m.title}
      </h2>
      <div role="status">{saved && <div className={`notice ${saved.warn ? 'notice-info' : 'notice-ok'}`}>{saved.text}</div>}</div>

      <div className="field">
        <label htmlFor={ids.amount}>{m.amount}</label>
        <div className="input-row capture-amount">
          <span aria-hidden="true">{currency === 'DOP' ? 'RD$' : currency}</span>
          <input
            ref={amountInput}
            id={ids.amount}
            inputMode="decimal"
            autoComplete="off"
            enterKeyHint="next"
            placeholder="0.00"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            autoFocus
          />
        </div>
      </div>

      <fieldset className="field capture-chips">
        <legend>{m.category}</legend>
        <div className="chip-grid">
          {quick.map((c) => (
            <button key={c.id} type="button" className={`btn btn-small ${category === c.id ? 'btn-primary' : 'btn-ghost'}`} aria-pressed={category === c.id} onClick={() => setCategory(c.id)}>
              {name(c)}
            </button>
          ))}
        </div>
        {others.length > 0 && (
          <div className="input-row">
            <label htmlFor={ids.other} className="visually-hidden">
              {m.otherCategory}
            </label>
            <select id={ids.other} value={others.some((c) => c.id === category) ? category : ''} onChange={(e) => setCategory(e.target.value)}>
              <option value="">{m.otherCategory}</option>
              {others.map((c) => (
                <option key={c.id} value={c.id}>
                  {name(c)}
                </option>
              ))}
            </select>
          </div>
        )}
      </fieldset>

      <fieldset className="field capture-chips">
        <legend>{m.paidWith}</legend>
        <div className="chip-grid">
          {payers.map((p) => (
            <button key={p.id} type="button" className={`btn btn-small ${payer === p.id ? 'btn-primary' : 'btn-ghost'}`} aria-pressed={payer === p.id} onClick={() => setPayer(p.id)}>
              {name(p)}
            </button>
          ))}
        </div>
      </fieldset>

      <div className="field">
        <input
          ref={photoInput}
          id={ids.photo}
          type="file"
          accept={RECEIPT_TYPES.join(',')}
          capture="environment"
          className="visually-hidden"
          onChange={(e) => setPhoto(e.target.files?.[0] ?? null)}
        />
        <label htmlFor={ids.photo} className="btn btn-ghost btn-block">
          {photo ? format(m.photoChosen, { name: photo.name }) : m.photo}
        </label>
      </div>

      {more ? (
        <div className="stack">
          <div className="field">
            <label htmlFor={ids.payee}>{m.payee}</label>
            <div className="input-row">
              <input id={ids.payee} maxLength={120} autoComplete="off" value={payee} onChange={(e) => setPayee(e.target.value)} />
            </div>
          </div>
          <div className="field">
            <label htmlFor={ids.date}>{m.date}</label>
            <div className="input-row">
              <input id={ids.date} type="date" max={today} value={date} onChange={(e) => setDate(e.target.value)} />
            </div>
          </div>
          <div className="field">
            <label htmlFor={ids.note}>{m.note}</label>
            <div className="input-row">
              <input id={ids.note} maxLength={200} autoComplete="off" value={note} onChange={(e) => setNote(e.target.value)} />
            </div>
          </div>
        </div>
      ) : (
        <button type="button" className="btn btn-ghost btn-small" onClick={() => setMore(true)}>
          {m.more}
        </button>
      )}

      {error && (
        <p className="notice notice-error" role="alert">
          {error}
        </p>
      )}
      <button type="submit" className="btn btn-primary btn-block capture-save" disabled={busy}>
        {busy ? m.saving : amountMinor ? format(m.saveAmount, { amount: formatMinor(amountMinor, currency, locale) }) : m.save}
      </button>
    </form>
  );
}
