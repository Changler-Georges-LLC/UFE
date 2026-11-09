'use client';

import type { Locale } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useState } from 'react';
import { format, type Messages } from '@/lib/i18n';
import { accountName, type LedgerAccount } from '@/lib/ledger';
import { formatMinor } from '@/lib/money';
import { CONFIRMATION_ERRORS, type PaymentConfirmation } from '@/lib/obligations';
import { payFromAccounts } from '@/lib/spending';

type M = Messages['obligations']['confirmations'];

/**
 * US-116 / FR-264: records a confirmed payment against the bill it paid. The amount and date are the
 * provider's; the person only says which bill, and whether to post the expense too.
 */
export function RecordConfirmation({
  spaceId,
  confirmation,
  accounts,
  locale,
  m,
  names,
}: {
  spaceId: string;
  confirmation: PaymentConfirmation;
  accounts: LedgerAccount[];
  locale: Locale;
  m: M;
  names: Messages['accountNames'];
}) {
  const router = useRouter();
  const ids = { bill: useId(), post: useId(), account: useId() };
  const payers = payFromAccounts(accounts);
  const first = confirmation.candidates[0];
  const [bill, setBill] = useState(first ? `${first.obligationId}|${first.scheduledOn}` : '');
  const [post, setPost] = useState(false);
  const [account, setAccount] = useState(payers.find((a) => a.moneyKind === 'bank')?.id ?? payers[0]?.id ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const dates = new Intl.DateTimeFormat(locale === 'es' ? 'es-DO' : locale, { day: 'numeric', month: 'long', timeZone: 'UTC' });
  const day = (iso: string) => dates.format(new Date(`${iso}T00:00:00Z`));

  if (confirmation.candidates.length === 0) return <p className="hint-text">{m.noCandidates}</p>;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const [obligationId, scheduledOn] = bill.split('|');
    setError(null);
    setBusy(true);
    const res = await fetch(`/v1/spaces/${spaceId}/payment-confirmations/${confirmation.id}/record`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ obligationId, scheduledOn, ...(post && account ? { paymentAccountId: account } : {}) }),
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) return router.refresh();
    const code = ((await res?.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code;
    setError(CONFIRMATION_ERRORS.find((c) => c === code) ? m.errors[code as (typeof CONFIRMATION_ERRORS)[number]] : m.errors.generic);
  }

  return (
    <form className="settle-form" onSubmit={submit} noValidate>
      {error && (
        <div className="notice notice-error" role="alert">
          {error}
        </div>
      )}
      <div className="field">
        <label htmlFor={ids.bill}>{m.bill}</label>
        <div className="input-row">
          <select id={ids.bill} value={bill} onChange={(e) => setBill(e.target.value)}>
            {confirmation.candidates.map((c) => (
              <option key={`${c.obligationId}|${c.scheduledOn}`} value={`${c.obligationId}|${c.scheduledOn}`}>
                {format(m.billOption, { payee: c.payee, date: day(c.dueOn), amount: formatMinor(c.amountMinor, confirmation.currency, locale) })}
                {c.sameAmount ? ` · ${m.sameAmount}` : ''}
              </option>
            ))}
          </select>
        </div>
      </div>
      {payers.length > 0 && (
        <>
          <div className="check-field">
            <input id={ids.post} type="checkbox" checked={post} onChange={(e) => setPost(e.target.checked)} />
            <label htmlFor={ids.post}>{m.post}</label>
          </div>
          <p className="hint-text">{m.postHint}</p>
          {post && (
            <div className="field">
              <label htmlFor={ids.account}>{m.account}</label>
              <div className="input-row">
                <select id={ids.account} value={account} onChange={(e) => setAccount(e.target.value)}>
                  {payers.map((a) => (
                    <option key={a.id} value={a.id}>
                      {accountName(a, names)}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}
        </>
      )}
      <button type="submit" className="btn btn-primary btn-small" disabled={busy || !bill}>
        {busy ? m.submitting : m.submit}
      </button>
    </form>
  );
}
