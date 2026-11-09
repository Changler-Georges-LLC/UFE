'use client';

import { type Locale, POLICY_KINDS, PREMIUM_CADENCES, type PolicyKind, type PremiumCadence } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import type { Messages } from '@/lib/i18n';
import { insuranceError } from '@/lib/insurance';
import { parseAmountToMinor } from '@/lib/money';

/** US-114 / FR-258: a policy as the person holds it — its coverage in the words of the policy, entered by them. */
export function PolicyForm({ spaceId, today, locale, t }: { spaceId: string; today: string; locale: Locale; t: Messages['insurance'] }) {
  const id = useId();
  const router = useRouter();
  const f = t.form;
  const [v, setV] = useState({ insurer: '', policyNumber: '', kind: 'vehicle' as PolicyKind, insured: '', coverage: '', sumInsured: '', premium: '', cadence: '' as PremiumCadence | '', startsOn: today, endsOn: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (patch: Partial<typeof v>) => setV((x) => ({ ...x, ...patch }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const sumInsuredMinor = v.sumInsured.trim() ? parseAmountToMinor(v.sumInsured, locale) : null;
    const premiumMinor = v.premium.trim() ? parseAmountToMinor(v.premium, locale) : null;
    if ((v.sumInsured.trim() && !sumInsuredMinor) || (v.premium.trim() && !premiumMinor) || sumInsuredMinor?.startsWith('-') || premiumMinor?.startsWith('-')) {
      setError(t.errors.amount);
      return;
    }
    setBusy(true);
    const res = await fetch(`/v1/spaces/${spaceId}/insurance`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({
        insurer: v.insurer,
        policyNumber: v.policyNumber || null,
        kind: v.kind,
        insured: v.insured,
        coverage: v.coverage || null,
        sumInsuredMinor,
        premiumMinor,
        premiumCadence: v.cadence || null,
        startsOn: v.startsOn,
        endsOn: v.endsOn,
      }),
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) {
      setV((x) => ({ ...x, insurer: '', policyNumber: '', insured: '', coverage: '', sumInsured: '', premium: '', endsOn: '' }));
      router.refresh();
      return;
    }
    setError(await insuranceError(res, t));
  }

  const input = (key: 'insurer' | 'policyNumber' | 'insured' | 'sumInsured' | 'premium', label: string, extra: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <div className="field">
      <label htmlFor={`${id}-${key}`}>{label}</label>
      <div className="input-row">
        <input id={`${id}-${key}`} value={v[key]} onChange={(e) => set({ [key]: e.target.value })} {...extra} />
      </div>
    </div>
  );

  return (
    <form className="stack" onSubmit={submit}>
      {input('insurer', f.insurer, { required: true, maxLength: 120 })}
      <div className="field-row">
        <div className="field">
          <label htmlFor={`${id}-kind`}>{f.kind}</label>
          <div className="input-row">
            <select id={`${id}-kind`} value={v.kind} onChange={(e) => set({ kind: e.target.value as PolicyKind })}>
              {POLICY_KINDS.map((k) => (
                <option key={k} value={k}>
                  {t.kinds[k]}
                </option>
              ))}
            </select>
          </div>
        </div>
        {input('policyNumber', f.policyNumber, { maxLength: 60 })}
      </div>
      {input('insured', f.insured, { required: true, maxLength: 160 })}
      <div className="field">
        <label htmlFor={`${id}-coverage`}>{f.coverage}</label>
        <div className="input-row">
          <textarea id={`${id}-coverage`} value={v.coverage} maxLength={2000} rows={3} onChange={(e) => set({ coverage: e.target.value })} />
        </div>
      </div>
      <div className="field-row">
        {input('sumInsured', f.sumInsured, { inputMode: 'decimal' })}
        {input('premium', f.premium, { inputMode: 'decimal' })}
        <div className="field">
          <label htmlFor={`${id}-cadence`}>{f.cadence}</label>
          <div className="input-row">
            <select id={`${id}-cadence`} value={v.cadence} onChange={(e) => set({ cadence: e.target.value as PremiumCadence | '' })}>
              <option value="">{f.noCadence}</option>
              {PREMIUM_CADENCES.map((c) => (
                <option key={c} value={c}>
                  {t.cadences[c]}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>
      <div className="field-row">
        <div className="field">
          <label htmlFor={`${id}-starts`}>{f.startsOn}</label>
          <div className="input-row">
            <input id={`${id}-starts`} type="date" value={v.startsOn} required onChange={(e) => set({ startsOn: e.target.value })} />
          </div>
        </div>
        <div className="field">
          <label htmlFor={`${id}-ends`}>{f.endsOn}</label>
          <div className="input-row">
            <input id={`${id}-ends`} type="date" value={v.endsOn} min={v.startsOn} required onChange={(e) => set({ endsOn: e.target.value })} />
          </div>
        </div>
      </div>
      <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
        {busy ? f.saving : f.save}
      </button>
      {error && (
        <p role="alert" className="notice notice-error">
          {error}
        </p>
      )}
    </form>
  );
}
