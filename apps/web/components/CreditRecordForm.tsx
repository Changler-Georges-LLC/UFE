'use client';

import { CREDIT_BUREAUS, CREDIT_ITEM_KINDS, CREDIT_ITEM_STATUSES, CREDIT_RETENTION_MONTHS, type CreditBureau, type CreditItemKind, type CreditItemStatus, DEFAULT_CREDIT_RETENTION_MONTHS, type Locale } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { CREDIT_ERRORS } from '@/lib/credit';
import { format, type Messages } from '@/lib/i18n';
import { parseAmountToMinor } from '@/lib/money';

interface Row {
  lender: string;
  kind: CreditItemKind;
  status: CreditItemStatus;
  balance: string;
  limit: string;
  daysLate: string;
}
const blank = (): Row => ({ lender: '', kind: 'credit_card', status: 'current', balance: '', limit: '', daysLate: '' });

/**
 * US-112 / FR-253, FR-254: the person copies what their report says — bureau, date, and each account
 * with its status as stated. There is nowhere to put a score, a verdict or a recommendation (FR-257).
 */
export function CreditRecordForm({ spaceId, today, locale, t }: { spaceId: string; today: string; locale: Locale; t: Messages['credit'] }) {
  const id = useId();
  const router = useRouter();
  const f = t.form;
  const [bureau, setBureau] = useState<CreditBureau>('transunion');
  const [bureauName, setBureauName] = useState('');
  const [reportDate, setReportDate] = useState(today);
  const [retain, setRetain] = useState<number>(DEFAULT_CREDIT_RETENTION_MONTHS);
  const [note, setNote] = useState('');
  const [rows, setRows] = useState<Row[]>([blank()]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const set = (i: number, patch: Partial<Row>) => setRows((all) => all.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setMessage(null);
    const items = [];
    for (const r of rows.filter((r) => r.lender.trim())) {
      const balanceMinor = r.balance.trim() ? parseAmountToMinor(r.balance, locale) : null;
      const limitMinor = r.limit.trim() ? parseAmountToMinor(r.limit, locale) : null;
      const daysLate = r.daysLate.trim() ? Number(r.daysLate) : null;
      if ((r.balance.trim() && !balanceMinor) || (r.limit.trim() && !limitMinor) || (daysLate !== null && (!Number.isInteger(daysLate) || daysLate < 0)) || balanceMinor?.startsWith('-') || limitMinor?.startsWith('-')) {
        setMessage({ ok: false, text: f.errors.amount });
        return;
      }
      items.push({ lender: r.lender.trim(), kind: r.kind, status: r.status, balanceMinor, limitMinor, daysLate });
    }
    setBusy(true);
    const res = await fetch(`/v1/spaces/${spaceId}/credit`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ bureau, bureauName: bureau === 'other' ? bureauName : null, reportDate, retainMonths: retain, note: note.trim() || null, items }),
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) {
      setRows([blank()]);
      setNote('');
      setMessage({ ok: true, text: f.saved });
      router.refresh();
      return;
    }
    const code = res ? ((await res.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code : undefined;
    const known = CREDIT_ERRORS.find((k) => k === code);
    setMessage({ ok: false, text: known ? f.errors[known] : f.errors.generic });
  }

  return (
    <form className="stack" onSubmit={submit}>
      <div className="field">
        <label htmlFor={`${id}-bureau`}>{f.bureau}</label>
        <div className="input-row">
          <select id={`${id}-bureau`} value={bureau} onChange={(e) => setBureau(e.target.value as CreditBureau)}>
            {CREDIT_BUREAUS.map((b) => (
              <option key={b} value={b}>
                {t.bureaus[b]}
              </option>
            ))}
          </select>
        </div>
      </div>
      {bureau === 'other' && (
        <div className="field">
          <label htmlFor={`${id}-bname`}>{f.bureauName}</label>
          <div className="input-row">
            <input id={`${id}-bname`} value={bureauName} maxLength={80} onChange={(e) => setBureauName(e.target.value)} />
          </div>
        </div>
      )}
      <div className="field-row">
        <div className="field">
          <label htmlFor={`${id}-date`}>{f.reportDate}</label>
          <div className="input-row">
            <input id={`${id}-date`} type="date" value={reportDate} max={today} onChange={(e) => setReportDate(e.target.value)} required />
          </div>
        </div>
        <div className="field">
          <label htmlFor={`${id}-retain`}>{f.retain}</label>
          <div className="input-row">
            <select id={`${id}-retain`} value={retain} onChange={(e) => setRetain(Number(e.target.value))}>
              {CREDIT_RETENTION_MONTHS.map((n) => (
                <option key={n} value={n}>
                  {format(f.retainOption, { n: String(n) })}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>
      <fieldset className="pref-space">
        <legend>{f.items}</legend>
        {rows.map((r, i) => (
          <div key={i} className="stack credit-item">
            <div className="field">
              <label htmlFor={`${id}-${i}-lender`}>{f.lender}</label>
              <div className="input-row">
                <input id={`${id}-${i}-lender`} value={r.lender} maxLength={120} onChange={(e) => set(i, { lender: e.target.value })} />
              </div>
            </div>
            <div className="field-row">
              <div className="field">
                <label htmlFor={`${id}-${i}-kind`}>{f.kind}</label>
                <div className="input-row">
                  <select id={`${id}-${i}-kind`} value={r.kind} onChange={(e) => set(i, { kind: e.target.value as CreditItemKind })}>
                    {CREDIT_ITEM_KINDS.map((k) => (
                      <option key={k} value={k}>
                        {t.kinds[k]}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="field">
                <label htmlFor={`${id}-${i}-status`}>{f.status}</label>
                <div className="input-row">
                  <select id={`${id}-${i}-status`} value={r.status} onChange={(e) => set(i, { status: e.target.value as CreditItemStatus })}>
                    {CREDIT_ITEM_STATUSES.map((s) => (
                      <option key={s} value={s}>
                        {t.statuses[s]}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>
            <div className="field-row">
              {(['balance', 'limit', 'daysLate'] as const).map((k) => (
                <div key={k} className="field">
                  <label htmlFor={`${id}-${i}-${k}`}>{f[k]}</label>
                  <div className="input-row">
                    <input id={`${id}-${i}-${k}`} inputMode={k === 'daysLate' ? 'numeric' : 'decimal'} value={r[k]} onChange={(e) => set(i, { [k]: e.target.value })} />
                  </div>
                </div>
              ))}
            </div>
            {rows.length > 1 && (
              <button type="button" className="btn btn-ghost btn-small" onClick={() => setRows((all) => all.filter((_, j) => j !== i))}>
                {f.removeItem}
              </button>
            )}
          </div>
        ))}
        <button type="button" className="btn btn-ghost btn-small" onClick={() => setRows((all) => [...all, blank()])}>
          {f.addItem}
        </button>
      </fieldset>
      <div className="field">
        <label htmlFor={`${id}-note`}>{f.note}</label>
        <div className="input-row">
          <input id={`${id}-note`} value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
        </div>
      </div>
      <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
        {busy ? f.saving : f.save}
      </button>
      {message && (
        <p role={message.ok ? 'status' : 'alert'} className={message.ok ? 'notice notice-info' : 'notice notice-error'}>
          {message.text}
        </p>
      )}
    </form>
  );
}
