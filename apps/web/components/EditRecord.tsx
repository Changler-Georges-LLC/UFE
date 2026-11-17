'use client';

import { type Locale, taxIdKind } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import type { Messages } from '@/lib/i18n';
import { minorToInput, parseAmountToMinor } from '@/lib/money';

type M = Messages['edit'];
export type EditFieldName = keyof M['fields'];

export interface EditField {
  name: EditFieldName;
  /** The API's own name for it. */
  key: string;
  kind: 'text' | 'email' | 'int' | 'money' | 'date';
  value: string | number | null;
  max?: number;
  /** May be emptied (sent as null); otherwise an emptied field keeps its value. */
  nullable?: boolean;
}

/**
 * US-070 / FR-140: what was added on the web can be changed on the web — a customer's terms, a
 * supplier's phone, an item's price, an asset's cost. Only what changed is sent.
 */
export function EditRecord({
  path,
  label,
  fields,
  archived,
  currency,
  locale,
  m,
}: {
  path: string;
  label: string;
  fields: EditField[];
  /** When the record can be set aside (archived) and brought back. */
  archived?: boolean;
  currency: string;
  locale: Locale;
  m: M;
}) {
  const router = useRouter();
  const base = useId();
  const initial = (f: EditField) => (f.value === null ? '' : f.kind === 'money' ? minorToInput(String(f.value), locale, currency) : String(f.value));
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(fields.map((f) => [f.key, initial(f)])));
  const [inactive, setInactive] = useState(Boolean(archived));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A tax ID whose check digit does not agree: kept only once the person confirms it is copied exactly.
  const [needsConfirm, setNeedsConfirm] = useState<'rnc' | 'cedula' | null>(null);
  const [confirmed, setConfirmed] = useState(false);

  function changes(): Record<string, unknown> | null {
    const body: Record<string, unknown> = {};
    for (const f of fields) {
      const raw = values[f.key]!.trim();
      if (raw === initial(f).trim()) continue;
      if (raw === '') {
        if (f.nullable) body[f.key] = null;
        continue;
      }
      if (f.kind === 'int') {
        if (!/^\d+$/.test(raw)) return null;
        body[f.key] = Number(raw);
      } else if (f.kind === 'money') {
        const minor = parseAmountToMinor(raw, locale, currency);
        if (minor === null) return null;
        body[f.key] = minor;
      } else body[f.key] = raw;
    }
    if (archived !== undefined && inactive !== archived) body.archived = inactive;
    return body;
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const body = changes();
    if (body === null) return setError(m.errors.invalid);
    if (Object.keys(body).length === 0) return setOpen(false);
    if (confirmed && needsConfirm && 'taxId' in body) body.taxIdConfirmed = true;
    setBusy(true);
    const res = await fetch(path, { method: 'PATCH', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(body) }).catch(() => null);
    setBusy(false);
    if (res?.ok) {
      setOpen(false);
      return router.refresh();
    }
    if (res?.status === 401) return router.replace('/entrar');
    const code = res ? ((await res.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code : undefined;
    if (code === 'tax_id_check_digit' && typeof body.taxId === 'string') {
      const kind = taxIdKind(body.taxId.replace(/[\s-]/g, '')) ?? 'rnc';
      setNeedsConfirm(kind);
      return setError(m.errors.checkDigit[kind]);
    }
    setError(res?.status === 400 ? m.errors.invalid : m.errors.generic);
  }

  if (!open) {
    return (
      <button type="button" className="btn btn-ghost btn-small" onClick={() => setOpen(true)} aria-label={`${m.edit}: ${label}`}>
        {m.edit}
      </button>
    );
  }

  return (
    <form className="stack edit-record" onSubmit={submit} noValidate aria-label={`${m.edit}: ${label}`}>
      {fields.map((f) => {
        const id = `${base}-${f.key}`;
        return (
          <div key={f.key} className="field">
            <label htmlFor={id}>{m.fields[f.name]}</label>
            <div className="input-row">
              <input
                id={id}
                type={f.kind === 'date' ? 'date' : f.kind === 'email' ? 'email' : 'text'}
                inputMode={f.kind === 'int' ? 'numeric' : f.kind === 'money' ? 'decimal' : undefined}
                maxLength={f.max}
                autoComplete="off"
                value={values[f.key]}
                onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
              />
            </div>
          </div>
        );
      })}
      {archived !== undefined && (
        <div className="check-field">
          <input id={`${base}-archived`} type="checkbox" checked={inactive} onChange={(e) => setInactive(e.target.checked)} />
          <label htmlFor={`${base}-archived`}>{m.inactive}</label>
        </div>
      )}
      {needsConfirm && (
        <div className="check-field">
          <input id={`${base}-tax-confirm`} type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
          <label htmlFor={`${base}-tax-confirm`}>{m.taxIdConfirm}</label>
        </div>
      )}
      {error && (
        <p className="notice notice-error" role="alert">
          {error}
        </p>
      )}
      <div className="settle-actions">
        <button type="submit" className="btn btn-primary btn-small" disabled={busy}>
          {busy ? m.saving : m.save}
        </button>
        <button type="button" className="btn btn-ghost btn-small" onClick={() => setOpen(false)} disabled={busy}>
          {m.cancel}
        </button>
      </div>
    </form>
  );
}
