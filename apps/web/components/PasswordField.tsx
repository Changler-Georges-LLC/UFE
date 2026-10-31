'use client';

import { useId, useState } from 'react';
import { PASSWORD_MAX } from '@/lib/validation';

type Props = {
  label: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete: 'current-password' | 'new-password';
  showLabel: string;
  hideLabel: string;
  hint?: string;
  error?: string;
};

export function PasswordField({ label, value, onChange, autoComplete, showLabel, hideLabel, hint, error }: Props) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const [visible, setVisible] = useState(false);
  const describedBy = [hint ? hintId : null, error ? errorId : null].filter(Boolean).join(' ') || undefined;

  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <div className="input-row" data-invalid={Boolean(error)}>
        <input
          id={id}
          type={visible ? 'text' : 'password'}
          name="password"
          autoComplete={autoComplete}
          required
          maxLength={PASSWORD_MAX}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          aria-invalid={Boolean(error)}
          aria-describedby={describedBy}
        />
        <button type="button" onClick={() => setVisible((v) => !v)} aria-pressed={visible}>
          {visible ? hideLabel : showLabel}
        </button>
      </div>
      {hint && (
        <span id={hintId} className="hint">
          {hint}
        </span>
      )}
      {error && (
        <span id={errorId} className="error">
          {error}
        </span>
      )}
    </div>
  );
}
