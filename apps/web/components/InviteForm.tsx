'use client';

import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useState } from 'react';
import { postJson } from '@/lib/api';
import { format, type Messages } from '@/lib/i18n';
import { isValidEmail } from '@/lib/validation';

type InvitableRole = 'administrator' | 'contributor' | 'viewer' | 'professional';

export function InviteForm({
  spaceId,
  roles,
  m,
}: {
  spaceId: string;
  roles: InvitableRole[];
  m: Messages['members'];
}) {
  const router = useRouter();
  const emailId = useId();
  const errorId = useId();
  const [email, setEmail] = useState('');
  // The least powerful role is the default; more access is a deliberate choice.
  const [role, setRole] = useState<InvitableRole>(roles.includes('viewer') ? 'viewer' : roles[0]!);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // E31 / FR-306: a professional seat ends by itself — 90 days unless chosen otherwise.
  const [seatDays, setSeatDays] = useState('90');
  const seatId = useId();

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    setSentTo(null);
    if (!isValidEmail(email)) {
      setFieldError(m.errors.email);
      return;
    }
    const days = Number(seatDays);
    if (role === 'professional' && (!Number.isInteger(days) || days < 1 || days > 365)) {
      setFormError(m.seat.daysInvalid);
      return;
    }
    setFieldError(null);
    setSubmitting(true);
    const result = await postJson(`/v1/spaces/${spaceId}/invitations`, { email: email.trim(), role, ...(role === 'professional' ? { seatDays: days } : {}) });
    setSubmitting(false);
    if (result.ok) {
      setSentTo(email.trim());
      setEmail('');
      router.refresh();
      return;
    }
    const code = result.error.code;
    if (code === 'already_member') setFormError(m.errors.alreadyMember);
    else if (code === 'role_not_assignable') setFormError(m.errors.role);
    else if (code === 'validation_failed') setFieldError(m.errors.email);
    else setFormError(m.errors.generic);
  }

  return (
    <form className="card" onSubmit={onSubmit} noValidate aria-labelledby="invite-title">
      <h2 id="invite-title">{m.inviteTitle}</h2>
      <p>{m.inviteLead}</p>

      <div role="status">{sentTo && <div className="notice notice-ok">{format(m.sent, { email: sentTo })}</div>}</div>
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
            autoComplete="off"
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

      <fieldset className="role-options">
        <legend>{m.role}</legend>
        {roles.map((r) => (
          <label key={r} className="role-option" data-checked={role === r}>
            <input type="radio" name="role" value={r} checked={role === r} onChange={() => setRole(r)} />
            <span>
              <span className="role-option-name">{m.roles[r]}</span>
              <span className="hint-text">{m.roleHelp[r]}</span>
            </span>
          </label>
        ))}
      </fieldset>

      {role === 'professional' && (
        <div className="field">
          <label htmlFor={seatId}>{m.seat.days}</label>
          <div className="input-row">
            <input id={seatId} inputMode="numeric" required value={seatDays} onChange={(e) => setSeatDays(e.target.value)} />
          </div>
          <span className="hint-text">{m.seat.daysHelp}</span>
        </div>
      )}

      <button type="submit" className="btn btn-primary btn-block" disabled={submitting}>
        {submitting ? m.submitting : m.submit}
      </button>
    </form>
  );
}
