'use client';

import type { Locale } from '@ufe/shared';
import { type FormEvent, useId, useState } from 'react';
import { postJson } from '@/lib/api';
import { format, type Messages } from '@/lib/i18n';
import { isValidEmail, isValidPassword, PASSWORD_MAX } from '@/lib/validation';

type Props = {
  locale: Locale;
  m: Pick<Messages, 'register' | 'checkEmail'>;
};

type FieldErrors = { email?: string; password?: string };

export function RegisterForm({ locale, m }: Props) {
  const ids = { email: useId(), password: useId(), hint: useId(), emailErr: useId(), passErr: useId() };
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const next: FieldErrors = {};
    if (!isValidEmail(email)) next.email = m.register.errors.email;
    if (!isValidPassword(password)) next.password = m.register.errors.password;
    setErrors(next);
    setFormError(null);
    if (next.email || next.password) return;

    setSubmitting(true);
    const result = await postJson('/v1/auth/register', { email: email.trim(), password, locale });
    setSubmitting(false);

    if (result.ok) {
      setSentTo(email.trim());
      return;
    }
    if (result.error.code === 'validation_failed') {
      setFormError(`${m.register.errors.email} ${m.register.errors.password}`);
    } else {
      setFormError(m.register.errors.generic);
    }
  }

  if (sentTo) return <CheckEmail email={sentTo} m={m.checkEmail} />;

  return (
    <form className="card" onSubmit={onSubmit} noValidate>
      <h1>{m.register.title}</h1>
      <p>{m.register.lead}</p>

      {formError && (
        <div className="notice notice-error" role="alert">
          {formError}
        </div>
      )}

      <div className="field">
        <label htmlFor={ids.email}>{m.register.email}</label>
        <div className="input-row" data-invalid={Boolean(errors.email)}>
          <input
            id={ids.email}
            type="email"
            name="email"
            autoComplete="email"
            inputMode="email"
            autoCapitalize="none"
            spellCheck={false}
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            aria-invalid={Boolean(errors.email)}
            aria-describedby={errors.email ? ids.emailErr : undefined}
          />
        </div>
        {errors.email && (
          <span id={ids.emailErr} className="error">
            {errors.email}
          </span>
        )}
      </div>

      <div className="field">
        <label htmlFor={ids.password}>{m.register.password}</label>
        <div className="input-row" data-invalid={Boolean(errors.password)}>
          <input
            id={ids.password}
            type={showPassword ? 'text' : 'password'}
            name="password"
            autoComplete="new-password"
            required
            maxLength={PASSWORD_MAX}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-invalid={Boolean(errors.password)}
            aria-describedby={errors.password ? `${ids.hint} ${ids.passErr}` : ids.hint}
          />
          <button type="button" onClick={() => setShowPassword((v) => !v)} aria-pressed={showPassword}>
            {showPassword ? m.register.hide : m.register.show}
          </button>
        </div>
        <span id={ids.hint} className="hint">
          {m.register.passwordHint}
        </span>
        {errors.password && (
          <span id={ids.passErr} className="error">
            {errors.password}
          </span>
        )}
      </div>

      <button type="submit" className="btn btn-primary btn-block" disabled={submitting}>
        {submitting ? m.register.submitting : m.register.submit}
      </button>
    </form>
  );
}

function CheckEmail({ email, m }: { email: string; m: Messages['checkEmail'] }) {
  const [state, setState] = useState<'idle' | 'sending' | 'sent'>('idle');

  async function resend() {
    setState('sending');
    await postJson('/v1/auth/verification/resend', { email });
    // The answer is the same whatever happened, so there is nothing else to show.
    setState('sent');
  }

  return (
    <section className="card" aria-labelledby="check-title">
      <div className="badge badge-blue" aria-hidden="true">
        <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <rect x="3" y="5" width="18" height="14" rx="2" />
          <path d="M3 7l9 6 9-6" />
        </svg>
      </div>
      <h1 id="check-title">{m.title}</h1>
      <p>{format(m.body, { email })}</p>
      <p>{m.spam}</p>
      <div role="status">{state === 'sent' && <div className="notice notice-ok">{m.resent}</div>}</div>
      <button type="button" className="btn btn-ghost btn-block" onClick={resend} disabled={state === 'sending'}>
        {state === 'sending' ? m.resending : m.resend}
      </button>
    </section>
  );
}
