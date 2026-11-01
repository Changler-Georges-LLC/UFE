'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useState } from 'react';
import { postJson } from '@/lib/api';
import type { Messages } from '@/lib/i18n';
import { isValidSpaceName, SPACE_NAME_MAX } from '@/lib/validation';

export type SharedSpaceKind = 'household' | 'business';

/** Creates a household (US-004) or business (US-005) space; the two differ only in their words and icon. */
export function NewSpaceForm({ kind, m }: { kind: SharedSpaceKind; m: Messages['newHousehold'] }) {
  const router = useRouter();
  const nameId = useId();
  const hintId = useId();
  const errorId = useId();
  const [name, setName] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    if (!isValidSpaceName(name)) {
      setFieldError(m.errors.name);
      return;
    }
    setFieldError(null);
    setSubmitting(true);
    const result = await postJson<{ space: { id: string } }>('/v1/spaces', { kind, name: name.trim() });
    if (result.ok) {
      router.push(`/inicio?creado=${encodeURIComponent(result.data.space.id)}`);
      router.refresh();
      return;
    }
    setSubmitting(false);
    if (result.status === 401) {
      router.replace('/entrar');
      return;
    }
    setFormError(result.error.code === 'validation_failed' ? m.errors.name : m.errors.generic);
  }

  return (
    <form className="card" onSubmit={onSubmit} noValidate>
      <div className="badge badge-blue" aria-hidden="true">
        <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          {kind === 'household' ? (
            <>
              <path d="M3 11l9-7 9 7" />
              <path d="M5 10v10h14V10" />
            </>
          ) : (
            <>
              <path d="M4 9h16l-1-5H5z" />
              <path d="M5 9v11h14V9" />
              <path d="M10 20v-5h4v5" />
            </>
          )}
        </svg>
      </div>
      <h1>{m.title}</h1>
      <p>{m.lead}</p>
      {formError && (
        <div className="notice notice-error" role="alert">
          {formError}
        </div>
      )}
      <div className="field">
        <label htmlFor={nameId}>{m.name}</label>
        <div className="input-row" data-invalid={Boolean(fieldError)}>
          <input
            id={nameId}
            name="name"
            autoComplete="off"
            required
            maxLength={SPACE_NAME_MAX}
            value={name}
            onChange={(e) => setName(e.target.value)}
            aria-invalid={Boolean(fieldError)}
            aria-describedby={fieldError ? `${hintId} ${errorId}` : hintId}
          />
        </div>
        <span id={hintId} className="hint">
          {m.nameHint}
        </span>
        {fieldError && (
          <span id={errorId} className="error">
            {fieldError}
          </span>
        )}
      </div>
      <div className="notice notice-info">{m.privacy}</div>
      <button type="submit" className="btn btn-primary btn-block" disabled={submitting}>
        {submitting ? m.submitting : m.submit}
      </button>
      <div className="card-links">
        <Link href="/inicio">{m.cancel}</Link>
      </div>
    </form>
  );
}
