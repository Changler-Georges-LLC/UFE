'use client';

import type { Locale } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { useId, useRef, useState } from 'react';
import { format, type Messages } from '@/lib/i18n';
import { accountName, type LedgerAccount } from '@/lib/ledger';
import { parseAmountToMinor } from '@/lib/money';
import type { BatchView, NotebookPreview } from '@/lib/notebook';

type M = Messages['notebook'];
interface Row {
  date: string;
  description: string;
  amount: string;
  direction: 'in' | 'out';
  categoryAccountId: string;
}

/**
 * US-060 / FR-121, FR-122: a notebook page typed in, row by row. "Revisar" asks the API what each row
 * would be — new, already recorded, refused, possible duplicate — and writes nothing; only then can
 * the page be saved, all of it or none.
 */
export function NotebookEditor({
  spaceId,
  money,
  categories,
  today,
  currency,
  locale,
  m,
  names,
}: {
  spaceId: string;
  money: LedgerAccount[];
  /** Where money in and money out may land. */
  categories: { in: LedgerAccount[]; out: LedgerAccount[] };
  today: string;
  currency: string;
  locale: Locale;
  m: M;
  names: Messages['accountNames'];
}) {
  const router = useRouter();
  const id = useId();
  const blank = (): Row => ({ date: today, description: '', amount: '', direction: 'out', categoryAccountId: '' });
  const [account, setAccount] = useState(money.find((a) => a.moneyKind === 'cash')?.id ?? money[0]?.id ?? '');
  const [rows, setRows] = useState<Row[]>([blank()]);
  const [preview, setPreview] = useState<NotebookPreview | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef<string | null>(null);

  const set = (i: number, patch: Partial<Row>) => {
    setPreview(null);
    setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  };
  const payload = () => {
    const parsed = rows.map((r) => ({ ...r, minor: parseAmountToMinor(r.amount, locale, currency) }));
    if (parsed.some((r) => !r.date || !r.description.trim() || !r.minor)) return null;
    return {
      moneyAccountId: account,
      rows: parsed.map((r) => ({
        date: r.date,
        description: r.description.trim(),
        amountMinor: r.minor!,
        direction: r.direction,
        ...(r.categoryAccountId ? { categoryAccountId: r.categoryAccountId } : {}),
      })),
    };
  };

  async function review() {
    setMessage(null);
    const body = payload();
    if (!body) return setMessage({ ok: false, text: m.errors.rows });
    setBusy(true);
    const res = await fetch(`/v1/spaces/${spaceId}/imports/notebook/preview`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(body),
    }).catch(() => null);
    setBusy(false);
    if (!res?.ok) return setMessage({ ok: false, text: m.errors.generic });
    setPreview(((await res.json()) as { preview: NotebookPreview }).preview);
  }

  async function save() {
    const body = payload();
    if (!body) return;
    key.current ??= crypto.randomUUID();
    setBusy(true);
    const res = await fetch(`/v1/spaces/${spaceId}/imports/notebook`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key.current },
      credentials: 'same-origin',
      body: JSON.stringify(body),
    }).catch(() => null);
    setBusy(false);
    key.current = null;
    if (!res?.ok) return setMessage({ ok: false, text: m.errors.generic });
    const { batch } = (await res.json()) as { batch: BatchView };
    setMessage({ ok: true, text: format(m.saved, { written: String(batch.writtenCount), already: String(batch.alreadyRecordedCount) }) });
    setRows([blank()]);
    setPreview(null);
    router.refresh();
  }

  const statusOf = (i: number) => preview?.rows[i];

  return (
    <section className="card wide-card" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{m.title}</h2>
      <p className="hint-text">{m.guide}</p>
      <div role="status">{message && <div className={`notice ${message.ok ? 'notice-ok' : 'notice-error'}`}>{message.text}</div>}</div>
      <div className="field">
        <label htmlFor={`${id}-account`}>{m.account}</label>
        <div className="input-row">
          <select
            id={`${id}-account`}
            value={account}
            onChange={(e) => {
              setPreview(null);
              setAccount(e.target.value);
            }}
          >
            {money.map((a) => (
              <option key={a.id} value={a.id}>
                {accountName(a, names)}
              </option>
            ))}
          </select>
        </div>
      </div>
      <ol className="notebook-rows">
        {rows.map((r, i) => {
          const p = statusOf(i);
          return (
            <li key={i} className={`notebook-row ${p?.status === 'refused' ? 'notebook-row-refused' : ''}`} aria-label={format(m.rowLabel, { n: String(i + 1) })}>
              <div className="notebook-row-top">
                <input aria-label={m.date} type="date" max={today} value={r.date} onChange={(e) => set(i, { date: e.target.value })} />
                <select aria-label={m.direction} value={r.direction} onChange={(e) => set(i, { direction: e.target.value as Row['direction'], categoryAccountId: '' })}>
                  <option value="out">{m.directions.out}</option>
                  <option value="in">{m.directions.in}</option>
                </select>
                <input aria-label={m.amount} inputMode="decimal" className="num" placeholder="0.00" value={r.amount} onChange={(e) => set(i, { amount: e.target.value })} />
              </div>
              <input aria-label={m.description} placeholder={m.description} maxLength={120} value={r.description} onChange={(e) => set(i, { description: e.target.value })} />
              <div className="notebook-row-category">
                <select aria-label={m.category} value={r.categoryAccountId} onChange={(e) => set(i, { categoryAccountId: e.target.value })}>
                  <option value="">{m.categoryDefault}</option>
                  {categories[r.direction].map((a) => (
                    <option key={a.id} value={a.id}>
                      {accountName(a, names)}
                    </option>
                  ))}
                </select>
                {rows.length > 1 && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-small"
                    aria-label={format(m.removeRow, { n: String(i + 1) })}
                    onClick={() => {
                      setPreview(null);
                      setRows(rows.filter((_, j) => j !== i));
                    }}
                  >
                    ×
                  </button>
                )}
              </div>
              {p && (
                <p className={`hint-text ${p.status === 'refused' ? 'budget-over' : ''}`}>
                  {m.statuses[p.status]}
                  {p.reason && ` · ${m.reasons[p.reason]}`}
                  {p.possibleDuplicate && ` · ${format(m.possibleDuplicate, { description: p.possibleDuplicate.description })}`}
                </p>
              )}
            </li>
          );
        })}
      </ol>
      <button
        type="button"
        className="btn btn-ghost btn-small"
        onClick={() => {
          setPreview(null);
          setRows([...rows, { ...blank(), date: rows.at(-1)?.date ?? today }]);
        }}
      >
        {m.addRow}
      </button>
      {preview && (
        <p className="hint-text">
          {format(m.summary, { new: String(preview.counts.new), already: String(preview.counts.alreadyRecorded), refused: String(preview.counts.refused) })}
        </p>
      )}
      {preview && preview.counts.refused > 0 && <p className="notice notice-error">{m.blocked}</p>}
      <div className="settle-actions">
        {!preview ? (
          <button type="button" className="btn btn-primary" disabled={busy} onClick={review}>
            {busy ? m.reviewing : m.review}
          </button>
        ) : (
          <>
            <button type="button" className="btn btn-primary" disabled={busy || preview.counts.refused > 0} onClick={save}>
              {busy ? m.saving : format(m.save, { count: String(preview.counts.new) })}
            </button>
            <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => setPreview(null)}>
              {m.edit}
            </button>
          </>
        )}
      </div>
    </section>
  );
}
