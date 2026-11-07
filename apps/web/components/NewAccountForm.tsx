'use client';

import type { Locale } from '@ufe/shared';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useRef, useState } from 'react';
import type { Messages } from '@/lib/i18n';
import { MONEY_KINDS, type MoneyKind } from '@/lib/ledger';
import { parseAmountToMinor } from '@/lib/money';

/** US-013: add where money really sits, with today's balance written as an entry. */
export function NewAccountForm({
  spaceId,
  currency,
  privateToMe = false,
  stayHere = false,
  today,
  locale,
  m,
}: {
  spaceId: string;
  currency: string;
  /** US-033: in a household the new account is the member's own, unseen by the rest. */
  privateToMe?: boolean;
  /** US-059: in onboarding, stay on the page and clear the form for the next account. */
  stayHere?: boolean;
  today: string;
  locale: Locale;
  m: Messages['moneyAccounts'];
}) {
  const router = useRouter();
  const ids = { name: useId(), institution: useId(), opening: useId(), date: useId() };
  const [kind, setKind] = useState<MoneyKind>('bank');
  const [name, setName] = useState('');
  const [institution, setInstitution] = useState('');
  const [opening, setOpening] = useState('');
  const [date, setDate] = useState(today);
  const [errors, setErrors] = useState<{ name?: string; opening?: string }>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const key = useRef<string | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    const openingMinor = opening.trim() ? parseAmountToMinor(opening, locale, currency) : null;
    const next: typeof errors = {};
    if (!name.trim() || name.trim().length > 80) next.name = m.errors.name;
    if (opening.trim() && !openingMinor) next.opening = m.errors.opening;
    setErrors(next);
    if (Object.keys(next).length > 0) return;

    key.current ??= crypto.randomUUID();
    setSubmitting(true);
    const res = await fetch(`/v1/spaces/${spaceId}/accounts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key.current },
      credentials: 'same-origin',
      body: JSON.stringify({
        kind,
        name: name.trim(),
        ...(institution.trim() ? { institution: institution.trim() } : {}),
        ...(openingMinor ? { openingBalanceMinor: openingMinor, openingDate: date } : {}),
      }),
    }).catch(() => null);
    setSubmitting(false);
    if (res?.ok) {
      const { account } = (await res.json()) as { account: { id: string } };
      if (stayHere) {
        // A fresh key, or the next account would replay this one.
        key.current = null;
        setName('');
        setInstitution('');
        setOpening('');
        return router.refresh();
      }
      router.push(`/libro/cuentas/${account.id}`);
      router.refresh();
      return;
    }
    const body = (await res?.json().catch(() => null)) as { error?: { code?: string } } | null;
    setFormError(body?.error?.code === 'currency_not_supported' ? m.errors.currency : m.errors.generic);
  }

  return (
    <form className="card wide-card" onSubmit={onSubmit} noValidate aria-labelledby="new-account-title">
      <h1 id="new-account-title">{m.title}</h1>
      <p>{m.lead}</p>
      {privateToMe && <p className="notice notice-info">{m.privateHelp}</p>}
      {formError && (
        <div className="notice notice-error" role="alert">
          {formError}
        </div>
      )}

      <fieldset className="role-options kind-grid">
        <legend>{m.kind}</legend>
        {MONEY_KINDS.map((k) => (
          <label key={k} className="role-option" data-checked={kind === k}>
            <input type="radio" name="kind" value={k} checked={kind === k} onChange={() => setKind(k)} />
            <span>
              <span className="role-option-name">{m.kinds[k]}</span>
              <span className="hint-text">{m.kindHelp[k]}</span>
            </span>
          </label>
        ))}
      </fieldset>

      <div className="field">
        <label htmlFor={ids.name}>{m.name}</label>
        <div className="input-row" data-invalid={Boolean(errors.name)}>
          <input
            id={ids.name}
            maxLength={80}
            autoComplete="off"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={m.nameHint}
            aria-invalid={Boolean(errors.name)}
          />
        </div>
        {errors.name && <span className="error">{errors.name}</span>}
      </div>

      <div className="field">
        <label htmlFor={ids.institution}>{m.institution}</label>
        <div className="input-row">
          <input
            id={ids.institution}
            maxLength={80}
            autoComplete="off"
            value={institution}
            onChange={(e) => setInstitution(e.target.value)}
            placeholder={m.institutionHint}
          />
        </div>
      </div>

      <div className="field-row">
        <div className="field">
          <label htmlFor={ids.opening}>
            {kind === 'credit_card' ? m.openingCard : m.opening} ({currency === 'DOP' ? 'RD$' : currency})
          </label>
          <div className="input-row" data-invalid={Boolean(errors.opening)}>
            <input
              id={ids.opening}
              inputMode="decimal"
              autoComplete="off"
              className="num"
              value={opening}
              onChange={(e) => setOpening(e.target.value)}
              placeholder="0.00"
              aria-invalid={Boolean(errors.opening)}
              aria-describedby={`${ids.opening}-hint`}
            />
          </div>
          <span id={`${ids.opening}-hint`} className="hint">
            {m.openingHint}
          </span>
          {errors.opening && <span className="error">{errors.opening}</span>}
        </div>
        <div className="field">
          <label htmlFor={ids.date}>{m.openingDate}</label>
          <div className="input-row">
            <input id={ids.date} type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
        </div>
      </div>

      <button type="submit" className="btn btn-primary btn-block" disabled={submitting}>
        {submitting ? m.submitting : m.submit}
      </button>
      <div className="card-links">
        <Link href="/libro">{m.cancel}</Link>
      </div>
    </form>
  );
}
