'use client';

import { cleanTaxId, TAX_ANSWER_OPTIONS, TAX_QUESTIONS, type TaxAnswers, type TaxQuestion } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useRef, useState } from 'react';
import type { Messages } from '@/lib/i18n';

type M = Messages['taxProfile'];

async function errorCode(res: Response | null): Promise<string | undefined> {
  return ((await res?.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code;
}

function errorText(m: M, code: string | undefined): string {
  return (code && m.errors[code as keyof M['errors']]) || m.errors.generic;
}

/** E16 / US-085: three questions about what the DGII registered — each with an honest "I don't know". */
export function TaxQuestionnaire({ spaceId, m }: { spaceId: string; m: M }) {
  const router = useRouter();
  const name = useId();
  const [answers, setAnswers] = useState<Partial<TaxAnswers>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef<string | null>(null);
  const complete = TAX_QUESTIONS.every((q) => answers[q]);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!complete) return;
    setError(null);
    setBusy(true);
    key.current ??= crypto.randomUUID();
    const res = await fetch(`/v1/spaces/${spaceId}/tax-determinations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key.current },
      credentials: 'same-origin',
      body: JSON.stringify(answers),
    }).catch(() => null);
    setBusy(false);
    key.current = null;
    if (res?.ok) {
      setAnswers({});
      return router.refresh();
    }
    if (res?.status === 401) return router.replace('/entrar');
    setError(errorText(m, await errorCode(res)));
  }

  return (
    <form className="card stack" noValidate onSubmit={onSubmit} aria-labelledby={`${name}-title`}>
      <h2 id={`${name}-title`}>{m.form.title}</h2>
      <p className="hint-text">{m.form.lead}</p>
      {TAX_QUESTIONS.map((q) => (
        <fieldset key={q} className="tax-question">
          <legend>{m.questions[q].label}</legend>
          {TAX_ANSWER_OPTIONS[q].map((option) => (
            <label key={option} className="check-field">
              <input type="radio" name={`${name}-${q}`} value={option} checked={answers[q] === option} onChange={() => setAnswers((a) => ({ ...a, [q]: option }))} />
              <span>{(m.questions[q].options as Record<string, string>)[option]}</span>
            </label>
          ))}
        </fieldset>
      ))}
      {error && (
        <p className="notice notice-error" role="alert">
          {error}
        </p>
      )}
      <button type="submit" className="btn btn-primary" disabled={!complete || busy}>
        {busy ? m.form.submitting : m.form.submit}
      </button>
    </form>
  );
}

/** FR-173, FR-177: the taxpayer confirms a determined category from a date; nothing earlier changes. */
export function ConfirmTaxProfile({ spaceId, determinationId, taxId, today, m }: { spaceId: string; determinationId: string; taxId: string; today: string; m: M }) {
  const router = useRouter();
  const ids = { taxId: useId(), activity: useId(), from: useId(), digit: useId() };
  const [number, setNumber] = useState(taxId);
  const [activity, setActivity] = useState('');
  const [from, setFrom] = useState(today);
  const [digitConfirmed, setDigitConfirmed] = useState(false);
  const [askDigit, setAskDigit] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(null);
    const cleaned = cleanTaxId(number);
    if (!cleaned || (cleaned.length !== 9 && cleaned.length !== 11)) return setMessage({ ok: false, text: m.errors.validation_failed });
    setBusy(true);
    const res = await fetch(`/v1/spaces/${spaceId}/tax-profile`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ determinationId, taxId: cleaned, effectiveFrom: from, ...(activity.trim() ? { activity: activity.trim() } : {}), ...(digitConfirmed ? { taxIdConfirmed: true } : {}) }),
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) {
      setMessage({ ok: true, text: m.confirm.saved });
      return router.refresh();
    }
    if (res?.status === 401) return router.replace('/entrar');
    const code = await errorCode(res);
    if (code === 'tax_id_check_digit') setAskDigit(true);
    setMessage({ ok: false, text: errorText(m, code) });
  }

  return (
    <form className="stack edit-record" noValidate onSubmit={onSubmit} aria-label={m.confirm.title}>
      <p className="person-name">{m.confirm.title}</p>
      <p className="hint-text">{m.confirm.lead}</p>
      <div className="field-row">
        <div className="field">
          <label htmlFor={ids.taxId}>{m.confirm.taxId}</label>
          <div className="input-row">
            <input id={ids.taxId} inputMode="numeric" autoComplete="off" className="num" value={number} onChange={(e) => setNumber(e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label htmlFor={ids.from}>{m.confirm.from}</label>
          <div className="input-row">
            <input id={ids.from} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </div>
        </div>
      </div>
      <div className="field">
        <label htmlFor={ids.activity}>{m.confirm.activity}</label>
        <div className="input-row">
          <input id={ids.activity} maxLength={200} autoComplete="off" value={activity} onChange={(e) => setActivity(e.target.value)} aria-describedby={`${ids.activity}-hint`} />
        </div>
        <p id={`${ids.activity}-hint`} className="hint-text">
          {m.confirm.activityHint}
        </p>
      </div>
      {askDigit && (
        <label className="check-field" htmlFor={ids.digit}>
          <input id={ids.digit} type="checkbox" checked={digitConfirmed} onChange={(e) => setDigitConfirmed(e.target.checked)} />
          <span>{m.confirm.confirmDigit}</span>
        </label>
      )}
      {message && (
        <p className={`notice ${message.ok ? 'notice-success' : 'notice-error'}`} role={message.ok ? 'status' : 'alert'}>
          {message.text}
        </p>
      )}
      <button type="submit" className="btn btn-primary btn-small" disabled={busy}>
        {busy ? m.confirm.submitting : m.confirm.submit}
      </button>
    </form>
  );
}

/**
 * US-087 / AC-16.2: disagree with one step — pick another answer to this question only. The result is a
 * new determination linked to this one; this one is never edited.
 */
export function ReviseStep({ spaceId, determinationId, question, answer, m }: { spaceId: string; determinationId: string; question: TaxQuestion; answer: string; m: M }) {
  const router = useRouter();
  const name = useId();
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState(answer);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef<string | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (choice === answer) return setOpen(false);
    setError(null);
    setBusy(true);
    key.current ??= crypto.randomUUID();
    const res = await fetch(`/v1/spaces/${spaceId}/tax-determinations/${determinationId}/revise`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key.current },
      credentials: 'same-origin',
      body: JSON.stringify({ question, answer: choice }),
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) {
      const next = ((await res.json()) as { determination: { id: string } }).determination;
      key.current = null;
      return router.push(`/perfil-fiscal/${next.id}`);
    }
    if (res?.status === 401) return router.replace('/entrar');
    key.current = null;
    setError(errorText(m, await errorCode(res)));
  }

  if (!open) {
    return (
      <span className="settle-actions">
        <button type="button" className="btn btn-ghost btn-small" onClick={() => setOpen(true)}>
          {m.revise.open}
        </button>
      </span>
    );
  }
  return (
    <form className="stack edit-record" noValidate onSubmit={onSubmit} aria-label={m.revise.title}>
      <fieldset className="tax-question">
        <legend>{m.revise.title}</legend>
        {TAX_ANSWER_OPTIONS[question].map((option) => (
          <label key={option} className="check-field">
            <input type="radio" name={name} value={option} checked={choice === option} onChange={() => setChoice(option)} />
            <span>{(m.questions[question].options as Record<string, string>)[option]}</span>
          </label>
        ))}
      </fieldset>
      <p className="hint-text">{m.revise.hint}</p>
      {error && (
        <p className="notice notice-error" role="alert">
          {error}
        </p>
      )}
      <div className="settle-actions">
        <button type="submit" className="btn btn-primary btn-small" disabled={busy || choice === answer}>
          {busy ? m.revise.saving : m.revise.save}
        </button>
        <button type="button" className="btn btn-ghost btn-small" onClick={() => setOpen(false)} disabled={busy}>
          {m.revise.cancel}
        </button>
      </div>
    </form>
  );
}
