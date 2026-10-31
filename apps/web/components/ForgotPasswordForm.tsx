'use client';

import Link from 'next/link';
import { type FormEvent, useId, useState } from 'react';
import { postJson } from '@/lib/api';
import { retryMinutes } from '@/lib/auth-errors';
import { format, type Messages } from '@/lib/i18n';
import { isValidEmail } from '@/lib/validation';

export function ForgotPasswordForm({ m }: { m: Messages['forgot'] }) {
  const emailId = useId();
  const errorId = useId();
  const [email, setEmail] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [sentTo, setSentTo] = useState<string | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    if (!isValidEmail(email)) {
      setFieldError(m.errors.email);
      return;
    }
    setFieldError(null);
    setSubmitting(true);
    const result = await postJson('/v1/auth/password/forgot', { email: email.trim() });
    setSubmitting(false);
    if (result.ok) {
      setSentTo(email.trim());
    } else if (result.error.code === 'rate_limited') {
      setFormError(format(m.errors.rateLimited, { minutes: String(retryMinutes(result.error, 60)) }));
    } else {
      setFormError(m.errors.generic);
    }
  }

  if (sentTo) {
    return (
      <section className="card" aria-labelledby="forgot-sent">
        <div className="badge badge-blue" aria-hidden="true">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <rect x="3" y="5" width="18" height="14" rx="2" />
            <path d="M3 7l9 6 9-6" />
          </svg>
        </div>
        <h1 id="forgot-sent">{m.sentTitle}</h1>
        <p>{format(m.sentBody, { email: sentTo })}</p>
        <Link href="/entrar" className="btn btn-ghost btn-block">
          {m.back}
        </Link>
      </section>
    );
  }

  return (
    <form className="card" onSubmit={onSubmit} noValidate>
      <h1>{m.title}</h1>
      <p>{m.lead}</p>
      {formError && (
        <div className="notice notice-error" role="alert">
          {formError}
        </div>
      )}
      <div className="field">
        <label htmlFor={emailId}>{m.email}</label>
        <div className="input-row" data-invalid={Boolean(fieldError)}>
          <input
            id={emailId}
            type="email"
            name="email"
            autoComplete="email"
            inputMode="email"
            autoCapitalize="none"
            spellCheck={false}
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            aria-invalid={Boolean(fieldError)}
            aria-describedby={fieldError ? errorId : undefined}
          />
        </div>
        {fieldError && (
          <span id={errorId} className="error">
            {fieldError}
          </span>
        )}
      </div>
      <button type="submit" className="btn btn-primary btn-block" disabled={submitting}>
        {submitting ? m.submitting : m.submit}
      </button>
      <div className="card-links">
        <Link href="/entrar">{m.back}</Link>
      </div>
    </form>
  );
}
