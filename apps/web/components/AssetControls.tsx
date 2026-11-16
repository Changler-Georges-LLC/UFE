'use client';

import { EditRecord } from '@/components/EditRecord';
import { Estimate } from '@/components/Treatment';
import Link from 'next/link';
import type { Locale } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useRef, useState } from 'react';
import { ASSET_CATEGORIES, type AssetCategory, type AssetView, parseValuationToMinor, STANDING_TAG, VALUATION_BASES, type ValuationBasis } from '@/lib/assets';
import { format, type Messages } from '@/lib/i18n';
import { formatMinor } from '@/lib/money';
import { RECEIPT_TYPES, uploadDocument } from '@/lib/spending';

type M = Messages['assets'];

function errorText(code: string | undefined, m: M): string {
  switch (code) {
    case 'acquired_in_future':
      return m.errors.acquiredFuture;
    case 'valuation_in_future':
      return m.errors.valuationFuture;
    case 'valuation_before_acquired':
      return m.errors.beforeAcquired;
    case 'disposed_in_future':
      return m.dispose.errors.future;
    case 'disposed_before_acquired':
      return m.dispose.errors.beforeAcquired;
    default:
      return m.errors.generic;
  }
}

/**
 * US-031: one asset — what it is, what it is worth and on what that rests, or plainly that it has no
 * value yet (FR-067) — with every dated valuation and its documents.
 */
export function AssetCard({
  spaceId,
  asset,
  currency,
  today,
  locale,
  canEdit,
  m,
  edit,
  tr,
}: {
  spaceId: string;
  asset: AssetView;
  currency: string;
  today: string;
  locale: Locale;
  canEdit: boolean;
  m: M;
  /** US-070: correcting what was written about it — description, date, cost, note. */
  edit?: Messages['edit'];
  /** US-082: an estimated value renders as an estimate. */
  tr?: Messages['treatments'];
}) {
  const router = useRouter();
  const ids = { amount: useId(), date: useId(), basis: useId(), note: useId(), file: useId(), disposedOn: useId(), disposalNote: useId() };
  const a = asset;
  const money = (minor: string) => formatMinor(minor, currency, locale);
  const day = (iso: string) =>
    new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
  const [open, setOpen] = useState(false);
  const [disposing, setDisposing] = useState(false);
  const [disposedOn, setDisposedOn] = useState(today);
  const [disposalNote, setDisposalNote] = useState('');
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(today);
  const [basis, setBasis] = useState<ValuationBasis>('estimate');
  const [note, setNote] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const amountMinor = parseValuationToMinor(amount, locale, currency);
    if (amountMinor === null) return setError(m.errors.amount);
    if (!date) return setError(m.errors.date);
    key.current ??= crypto.randomUUID();
    setBusy(true);
    const res = await fetch(`/v1/spaces/${spaceId}/assets/${a.id}/valuations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key.current },
      credentials: 'same-origin',
      body: JSON.stringify({ amountMinor, valuedOn: date, basis, ...(note.trim() ? { note: note.trim() } : {}) }),
    }).catch(() => null);
    if (!res?.ok) {
      setBusy(false);
      const code = ((await res?.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code;
      return setError(errorText(code, m));
    }
    key.current = null;
    // The valuation is saved; its document goes to the valuation it now is — the newest recorded.
    if (file) {
      const saved = ((await res.json()) as { asset: AssetView }).asset;
      const created = [...saved.valuations].sort((x, y) => y.createdAt.localeCompare(x.createdAt))[0]!;
      const uploaded = await uploadDocument(`/v1/spaces/${spaceId}/assets/${a.id}/valuations/${created.id}/evidence`, file);
      if (uploaded !== 'ok') {
        setBusy(false);
        setOpen(false);
        router.refresh();
        return setError(uploaded === 'type' ? m.errors.type : uploaded === 'size' ? m.errors.size : uploaded === 'full' ? m.errors.full : m.errors.savedNoFile);
      }
    }
    setBusy(false);
    setOpen(false);
    setAmount('');
    setNote('');
    setFile(null);
    router.refresh();
  }

  /** US-032: dispose of it (sold, lost, given away) or undo a disposal made by mistake. */
  async function lifecycle(path: 'dispose' | 'restore', body: Record<string, string>) {
    setError(null);
    setBusy(true);
    const res = await fetch(`/v1/spaces/${spaceId}/assets/${a.id}/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(body),
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) {
      setDisposing(false);
      setDisposalNote('');
      return router.refresh();
    }
    const code = ((await res?.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code;
    setError(errorText(code, m));
  }

  const gone = a.disposedOn !== null;

  return (
    <section className={`card wide-card asset-card ${gone ? 'is-disposed' : ''}`} aria-labelledby={`asset-${a.id}`}>
      <div className="card-head">
        <h2 id={`asset-${a.id}`}>{a.description}</h2>
        {/* US-064: its title, warranty or insurance, found by this link. */}
        <Link href={`/documentos?para=asset:${a.id}&nombre=${encodeURIComponent(a.description)}`} className="btn btn-ghost btn-small">
          {m.documentsLink}
        </Link>
        {gone ? <span className="tag">{m.dispose.tag}</span> : <span className={`tag ${STANDING_TAG[a.standing]}`}>{m.standing[a.standing]}</span>}
      </div>
      {gone && (
        <p className="hint-text">
          {format(m.dispose.disposed, { date: day(a.disposedOn!) })}
          {a.disposalNote && ` · ${a.disposalNote}`}
        </p>
      )}
      <p className="hint-text">
        {m.categories[a.category]} · {format(m.acquired, { date: day(a.acquiredOn) })} · {a.costMinor === null ? m.noCost : format(m.cost, { amount: money(a.costMinor) })}
        {a.note && ` · ${a.note}`}
      </p>
      {a.current ? (
        <p className="asset-value">
          {a.current.basis === 'estimate' && tr ? (
            // US-082: a value the owner estimated is an estimate — shown with its basis, never as a fact.
            <Estimate label={tr.estimate} basis={format(tr.assetBasis, { date: day(a.current.valuedOn) })}>
              {format(m.current, { amount: money(a.current.amountMinor) })}
            </Estimate>
          ) : (
            <>
              <span className="num">{format(m.current, { amount: money(a.current.amountMinor) })}</span>
              <span className="hint-text">{format(m.asOf, { date: day(a.current.valuedOn), basis: m.bases[a.current.basis] })}</span>
            </>
          )}
        </p>
      ) : (
        // FR-067: no valuation is said in words; no zero stands in for it.
        !gone && <p className="asset-unvalued">{m.unvalued}</p>
      )}

      {canEdit && !open && !disposing && (
        <div className="expected-actions">
          {gone ? (
            <button type="button" className="btn btn-ghost btn-small" disabled={busy} onClick={() => lifecycle('restore', {})}>
              {m.dispose.restore}
            </button>
          ) : (
            <>
              <button
                type="button"
                className="btn btn-ghost btn-small"
                aria-expanded={false}
                onClick={() => {
                  setOpen(true);
                  setError(null);
                }}
              >
                {m.value.open}
              </button>
              {edit && (
                <EditRecord
                  path={`/v1/spaces/${spaceId}/assets/${a.id}`}
                  label={a.description}
                  currency={currency}
                  locale={locale}
                  m={edit}
                  fields={[
                    { name: 'description', key: 'description', kind: 'text', value: a.description, max: 120 },
                    { name: 'acquiredOn', key: 'acquiredOn', kind: 'date', value: a.acquiredOn },
                    { name: 'cost', key: 'costMinor', kind: 'money', value: a.costMinor, nullable: true },
                    { name: 'note', key: 'note', kind: 'text', value: a.note, max: 200, nullable: true },
                  ]}
                />
              )}
              <button
                type="button"
                className="btn btn-ghost btn-small"
                aria-expanded={false}
                onClick={() => {
                  setDisposing(true);
                  setError(null);
                }}
              >
                {m.dispose.open}
              </button>
            </>
          )}
        </div>
      )}
      {disposing && (
        <form
          className="settle-form"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void lifecycle('dispose', { disposedOn, ...(disposalNote.trim() ? { note: disposalNote.trim() } : {}) });
          }}
        >
          {error && (
            <div className="notice notice-error" role="alert">
              {error}
            </div>
          )}
          <div className="field-row">
            <div className="field">
              <label htmlFor={ids.disposedOn}>{m.dispose.date}</label>
              <div className="input-row">
                <input id={ids.disposedOn} type="date" min={a.acquiredOn} max={today} value={disposedOn} onChange={(e) => setDisposedOn(e.target.value)} />
              </div>
            </div>
            <div className="field">
              <label htmlFor={ids.disposalNote}>{m.dispose.note}</label>
              <div className="input-row">
                <input id={ids.disposalNote} maxLength={200} autoComplete="off" value={disposalNote} onChange={(e) => setDisposalNote(e.target.value)} placeholder={m.dispose.noteHint} />
              </div>
            </div>
          </div>
          <div className="settle-actions">
            <button type="submit" className="btn btn-primary btn-small" disabled={busy}>
              {busy ? m.dispose.working : m.dispose.submit}
            </button>
            <button type="button" className="btn btn-ghost btn-small" onClick={() => setDisposing(false)} disabled={busy}>
              {m.dispose.cancel}
            </button>
          </div>
        </form>
      )}
      {error && !open && !disposing && (
        <div className="notice notice-error" role="alert">
          {error}
        </div>
      )}
      {open && (
        <form className="settle-form" onSubmit={submit} noValidate>
          {error && (
            <div className="notice notice-error" role="alert">
              {error}
            </div>
          )}
          <div className="field-row">
            <div className="field">
              <label htmlFor={ids.amount}>
                {m.value.amount} ({currency === 'DOP' ? 'RD$' : currency})
              </label>
              <div className="input-row">
                <input id={ids.amount} inputMode="decimal" className="num" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" />
              </div>
            </div>
            <div className="field">
              <label htmlFor={ids.date}>{m.value.date}</label>
              <div className="input-row">
                <input id={ids.date} type="date" min={a.acquiredOn} max={today} value={date} onChange={(e) => setDate(e.target.value)} />
              </div>
            </div>
          </div>
          <div className="field">
            <label htmlFor={ids.basis}>{m.value.basis}</label>
            <div className="input-row">
              <select id={ids.basis} value={basis} onChange={(e) => setBasis(e.target.value as ValuationBasis)}>
                {VALUATION_BASES.map((b) => (
                  <option key={b} value={b}>
                    {m.bases[b]}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div className="field">
            <label htmlFor={ids.note}>{m.value.note}</label>
            <div className="input-row">
              <input id={ids.note} maxLength={200} autoComplete="off" value={note} onChange={(e) => setNote(e.target.value)} />
            </div>
          </div>
          <div className="field">
            <label htmlFor={ids.file}>{m.value.file}</label>
            <input
              id={ids.file}
              type="file"
              accept={RECEIPT_TYPES.join(',')}
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              aria-describedby={`${ids.file}-help`}
            />
            <span id={`${ids.file}-help`} className="hint-text">
              {m.value.fileHelp}
            </span>
          </div>
          <div className="settle-actions">
            <button type="submit" className="btn btn-primary btn-small" disabled={busy}>
              {busy ? m.value.working : m.value.submit}
            </button>
            <button type="button" className="btn btn-ghost btn-small" onClick={() => setOpen(false)} disabled={busy}>
              {m.value.cancel}
            </button>
          </div>
        </form>
      )}

      {a.valuations.length > 0 && (
        <details className="goal-history">
          <summary>
            {m.historyTitle} ({a.valuations.length})
          </summary>
          <ul className="entries">
            {a.valuations.map((v) => (
              <li key={v.id} className="entry-row">
                <span className="entry-main">
                  <span className="person-name">{day(v.valuedOn)}</span>
                  <span className="hint-text">
                    {m.bases[v.basis]}
                    {v.note && ` · ${v.note}`}
                  </span>
                  {v.evidence.map((e) => (
                    <a key={e.documentId} className="hint-text" href={`/v1/spaces/${spaceId}/documents/${e.documentId}`} target="_blank" rel="noopener">
                      {m.evidence}: {e.filename}
                    </a>
                  ))}
                </span>
                <span className="num entry-amount">{money(v.amountMinor)}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

/** US-031: a new asset — what it is, when it came, what it cost, and optionally what it is worth now. */
export function AssetForm({ spaceId, currency, today, locale, m }: { spaceId: string; currency: string; today: string; locale: Locale; m: M }) {
  const router = useRouter();
  const f = m.form;
  const ids = { description: useId(), category: useId(), acquired: useId(), cost: useId(), value: useId(), basis: useId(), note: useId() };
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState<AssetCategory>('vehicle');
  const [acquired, setAcquired] = useState(today);
  const [cost, setCost] = useState('');
  const [value, setValue] = useState('');
  const [basis, setBasis] = useState<ValuationBasis>('estimate');
  const [note, setNote] = useState('');
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef<string | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(null);
    if (!description.trim()) return setMessage({ ok: false, text: m.errors.description });
    if (!acquired) return setMessage({ ok: false, text: m.errors.date });
    const costMinor = cost.trim() ? parseValuationToMinor(cost, locale, currency) : undefined;
    const valueMinor = value.trim() ? parseValuationToMinor(value, locale, currency) : undefined;
    if (costMinor === null || valueMinor === null) return setMessage({ ok: false, text: m.errors.amount });
    key.current ??= crypto.randomUUID();
    setBusy(true);
    const res = await fetch(`/v1/spaces/${spaceId}/assets`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key.current },
      credentials: 'same-origin',
      body: JSON.stringify({
        description: description.trim(),
        category,
        acquiredOn: acquired,
        ...(costMinor !== undefined ? { costMinor } : {}),
        ...(note.trim() ? { note: note.trim() } : {}),
        ...(valueMinor !== undefined ? { valuation: { amountMinor: valueMinor, basis } } : {}),
      }),
    }).catch(() => null);
    setBusy(false);
    key.current = null;
    if (res?.ok) {
      setMessage({ ok: true, text: format(f.saved, { name: description.trim() }) });
      setDescription('');
      setCost('');
      setValue('');
      setNote('');
      return router.refresh();
    }
    const code = ((await res?.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code;
    setMessage({ ok: false, text: errorText(code, m) });
  }

  return (
    <form className="card" onSubmit={onSubmit} noValidate aria-labelledby="asset-form-title">
      <h2 id="asset-form-title">{f.title}</h2>
      <div role="status">{message && <div className={`notice ${message.ok ? 'notice-ok' : 'notice-error'}`}>{message.text}</div>}</div>
      <div className="field">
        <label htmlFor={ids.description}>{f.description}</label>
        <div className="input-row">
          <input id={ids.description} maxLength={120} autoComplete="off" value={description} onChange={(e) => setDescription(e.target.value)} placeholder={f.descriptionHint} />
        </div>
      </div>
      <div className="field-row">
        <div className="field">
          <label htmlFor={ids.category}>{f.category}</label>
          <div className="input-row">
            <select id={ids.category} value={category} onChange={(e) => setCategory(e.target.value as AssetCategory)}>
              {ASSET_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {m.categories[c]}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="field">
          <label htmlFor={ids.acquired}>{f.acquired}</label>
          <div className="input-row">
            <input id={ids.acquired} type="date" max={today} value={acquired} onChange={(e) => setAcquired(e.target.value)} />
          </div>
        </div>
      </div>
      <div className="field">
        <label htmlFor={ids.cost}>
          {f.cost} ({currency === 'DOP' ? 'RD$' : currency})
        </label>
        <div className="input-row">
          <input id={ids.cost} inputMode="decimal" className="num" autoComplete="off" value={cost} onChange={(e) => setCost(e.target.value)} placeholder="0.00" aria-describedby={`${ids.cost}-help`} />
        </div>
        <span id={`${ids.cost}-help`} className="hint-text">
          {f.costHelp}
        </span>
      </div>
      <div className="field">
        <label htmlFor={ids.value}>
          {f.valueNow} ({currency === 'DOP' ? 'RD$' : currency})
        </label>
        <div className="input-row">
          <input id={ids.value} inputMode="decimal" className="num" autoComplete="off" value={value} onChange={(e) => setValue(e.target.value)} placeholder="0.00" aria-describedby={`${ids.value}-help`} />
        </div>
        <span id={`${ids.value}-help`} className="hint-text">
          {f.valueNowHelp}
        </span>
      </div>
      {value.trim() && (
        <div className="field">
          <label htmlFor={ids.basis}>{f.basis}</label>
          <div className="input-row">
            <select id={ids.basis} value={basis} onChange={(e) => setBasis(e.target.value as ValuationBasis)}>
              {VALUATION_BASES.map((b) => (
                <option key={b} value={b}>
                  {m.bases[b]}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}
      <div className="field">
        <label htmlFor={ids.note}>{f.note}</label>
        <div className="input-row">
          <input id={ids.note} maxLength={200} autoComplete="off" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
      </div>
      <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
        {busy ? f.submitting : f.submit}
      </button>
    </form>
  );
}
