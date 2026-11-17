'use client';

import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useRef, useState } from 'react';
import { format, type Messages } from '@/lib/i18n';
import { cleanTaxId, taxIdCheckDigitOk, taxIdKind } from '@ufe/shared';

/**
 * US-041 / FR-083, US-044 / FR-084: a customer or a supplier — name, tax ID if they have one, contact,
 * and the days of credit between them.
 */
export function CustomerForm({
  spaceId,
  m,
  kind = 'customer',
}: {
  spaceId: string;
  m: Messages['customers']['form'];
  kind?: 'customer' | 'supplier';
}) {
  const router = useRouter();
  const ids = { name: useId(), taxId: useId(), taxIdHelp: useId(), confirm: useId(), phone: useId(), email: useId(), terms: useId() };
  const [name, setName] = useState('');
  const [taxId, setTaxId] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [terms, setTerms] = useState('30');
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef<string | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(null);
    if (!name.trim()) return setMessage({ ok: false, text: m.errors.name });
    const tax = taxId.trim() ? cleanTaxId(taxId) : undefined;
    if (tax === null) return setMessage({ ok: false, text: m.errors.taxId });
    // The warning and the box to confirm already sit under the field.
    if (tax && taxIdCheckDigitOk(tax) === false && !confirmed) return document.getElementById(ids.taxId)?.focus();
    const days = Number(terms);
    if (!Number.isInteger(days) || days < 0 || days > 365) return setMessage({ ok: false, text: m.errors.terms });
    key.current ??= crypto.randomUUID();
    setBusy(true);
    const res = await fetch(`/v1/spaces/${spaceId}/${kind === 'customer' ? 'customers' : 'suppliers'}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key.current },
      credentials: 'same-origin',
      body: JSON.stringify({
        name: name.trim(),
        [kind === 'customer' ? 'creditTermsDays' : 'paymentTermsDays']: days,
        ...(tax ? { taxId: tax } : {}),
        ...(tax && confirmed && taxIdCheckDigitOk(tax) === false ? { taxIdConfirmed: true } : {}),
        ...(phone.trim() ? { phone: phone.trim() } : {}),
        ...(email.trim() ? { email: email.trim() } : {}),
      }),
    }).catch(() => null);
    setBusy(false);
    key.current = null;
    if (res?.ok) {
      setMessage({ ok: true, text: format(m.saved, { name: name.trim() }) });
      setName('');
      setTaxId('');
      setConfirmed(false);
      setPhone('');
      setEmail('');
      return router.refresh();
    }
    const code = res ? ((await res.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code : undefined;
    setMessage({ ok: false, text: code === 'tax_id_check_digit' && tax ? m.errors.checkDigit[taxIdKind(tax)!] : m.errors.generic });
  }

  // Shown once the typed number is whole and its check digit does not agree.
  const typed = taxId.trim() ? cleanTaxId(taxId) : null;
  const mismatch = typed !== null && taxIdCheckDigitOk(typed) === false;

  return (
    <form className="card" onSubmit={onSubmit} noValidate aria-labelledby="customer-form-title">
      <h2 id="customer-form-title">{m.title}</h2>
      <div role="status">{message && <div className={`notice ${message.ok ? 'notice-ok' : 'notice-error'}`}>{message.text}</div>}</div>
      <div className="field">
        <label htmlFor={ids.name}>{m.name}</label>
        <div className="input-row">
          <input id={ids.name} maxLength={120} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
      </div>
      <div className="field">
        <label htmlFor={ids.taxId}>{m.taxId}</label>
        <div className="input-row">
          <input
            id={ids.taxId}
            inputMode="numeric"
            autoComplete="off"
            value={taxId}
            onChange={(e) => {
              setTaxId(e.target.value);
              setConfirmed(false);
            }}
            placeholder="1-01-01063-2"
            aria-invalid={mismatch && !confirmed}
            aria-describedby={mismatch ? ids.taxIdHelp : undefined}
          />
        </div>
        {mismatch && (
          <>
            <span id={ids.taxIdHelp} className="error">
              {m.errors.checkDigit[taxIdKind(typed)!]}
            </span>
            <div className="check-field">
              <input id={ids.confirm} type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
              <label htmlFor={ids.confirm}>{m.taxIdConfirm}</label>
            </div>
          </>
        )}
      </div>
      <div className="field-row">
        <div className="field">
          <label htmlFor={ids.terms}>{m.terms}</label>
          <div className="input-row">
            <input id={ids.terms} type="number" min={0} max={365} inputMode="numeric" className="num" value={terms} onChange={(e) => setTerms(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label htmlFor={ids.phone}>{m.phone}</label>
          <div className="input-row">
            <input id={ids.phone} type="tel" autoComplete="off" value={phone} onChange={(e) => setPhone(e.target.value)} />
          </div>
        </div>
      </div>
      <div className="field">
        <label htmlFor={ids.email}>{m.email}</label>
        <div className="input-row">
          <input id={ids.email} type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
      </div>
      <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
        {busy ? m.submitting : m.submit}
      </button>
    </form>
  );
}
