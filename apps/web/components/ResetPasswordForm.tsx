'use client';

import Link from 'next/link';
import { type FormEvent, useState } from 'react';
import { PasswordField } from '@/components/PasswordField';
import { postJson } from '@/lib/api';
import { resetOutcome, type ResetOutcome } from '@/lib/auth-errors';
import type { Messages } from '@/lib/i18n';
import { isValidPassword } from '@/lib/validation';

export function ResetPasswordForm({ token, m }: { token: string | null; m: Messages['reset'] }) {
  const [password, setPassword] = useState('');
  const [fieldError, setFieldError] = useState<string | undefined>();
  const [submitting, setSubmitting] = useState(false);
  const [outcome, setOutcome] = useState<ResetOutcome | null>(null);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!isValidPassword(password)) {
      setFieldError(m.errors.password);
      return;
    }
    setFieldError(undefined);
    setSubmitting(true);
    const result = await postJson('/v1/auth/password/reset', { token, password });
    setSubmitting(false);
    if (!result.ok && result.error.code === 'validation_failed') {
      setFieldError(m.errors.password);
      return;
    }
    setOutcome(resetOutcome(result.ok ? null : result.error));
  }

  if (!token) return <Result tone="orange" title={m.invalidTitle} body={m.missingToken} href="/recuperar" action={m.requestNew} />;
  if (outcome === 'done') return <Result tone="green" title={m.doneTitle} body={m.doneBody} href="/entrar" action={m.signIn} />;
  if (outcome === 'expired') return <Result tone="orange" title={m.expiredTitle} body={m.expiredBody} href="/recuperar" action={m.requestNew} />;
  if (outcome === 'invalid') return <Result tone="orange" title={m.invalidTitle} body={m.invalidBody} href="/recuperar" action={m.requestNew} />;

  return (
    <form className="card" onSubmit={onSubmit} noValidate>
      <h1>{m.title}</h1>
      <p>{m.lead}</p>
      {outcome === 'error' && (
        <div className="notice notice-error" role="alert">
          {m.errors.generic}
        </div>
      )}
      <PasswordField
        label={m.password}
        value={password}
        onChange={setPassword}
        autoComplete="new-password"
        showLabel={m.show}
        hideLabel={m.hide}
        hint={m.hint}
        error={fieldError}
      />
      <button type="submit" className="btn btn-primary btn-block" disabled={submitting}>
        {submitting ? m.submitting : m.submit}
      </button>
    </form>
  );
}

function Result({ tone, title, body, href, action }: { tone: 'green' | 'orange'; title: string; body: string; href: string; action: string }) {
  return (
    <section className="card" aria-labelledby="reset-result" aria-live="polite">
      <div className={`badge badge-${tone}`} aria-hidden="true">
        <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
          {tone === 'green' ? (
            <path d="M4 12l5 5L20 6" />
          ) : (
            <>
              <circle cx="12" cy="12" r="9" />
              <path d="M12 7v6M12 17h.01" />
            </>
          )}
        </svg>
      </div>
      <h1 id="reset-result">{title}</h1>
      <p>{body}</p>
      <Link href={href} className={`btn btn-block ${tone === 'green' ? 'btn-primary' : 'btn-ghost'}`}>
        {action}
      </Link>
    </section>
  );
}
