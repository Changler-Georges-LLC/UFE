'use client';

import { useId, useState } from 'react';
import type { Messages } from '@/lib/i18n';

/** US-027: email reminders on or off, for the person — saved as soon as it is switched. */
export function ReminderToggle({ initial, m }: { initial: boolean; m: Messages['obligations']['reminders'] }) {
  const id = useId();
  const [on, setOn] = useState(initial);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function change(next: boolean) {
    setBusy(true);
    setNote(null);
    const res = await fetch('/v1/me/preferences', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ dueReminders: next }),
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) {
      setOn(next);
      setNote(m.saved);
    } else {
      setNote(m.error);
    }
  }

  return (
    <section className="card" id="avisos" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{m.title}</h2>
      <p className="hint-text">{m.help}</p>
      <div className="check-field">
        <input id={id} type="checkbox" checked={on} disabled={busy} onChange={(e) => change(e.target.checked)} />
        <label htmlFor={id}>{m.label}</label>
      </div>
      <p role="status" className="hint-text">
        {note}
      </p>
    </section>
  );
}
