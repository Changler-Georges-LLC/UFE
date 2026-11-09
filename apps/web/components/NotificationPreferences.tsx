'use client';

import type { DeliveryMode, NotificationCategory } from '@ufe/shared';
import { DELIVERY_MODES } from '@ufe/shared';
import { useId, useState } from 'react';
import type { Messages } from '@/lib/i18n';
import type { NotificationPreferences as Prefs } from '@/lib/notifications';

/**
 * US-084 / FR-171: per space and per category — right away, in the Monday digest, or not at all.
 * Each choice is saved as soon as it is made.
 */
export function NotificationPreferences({ initial, spaceLabels, m }: { initial: Prefs; spaceLabels: Record<string, string>; m: Messages['notifications']['prefs'] }) {
  const id = useId();
  const [spaces, setSpaces] = useState(initial.spaces);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  async function change(spaceId: string, category: NotificationCategory, mode: DeliveryMode) {
    const key = `${spaceId}:${category}`;
    setBusy(key);
    setNote(null);
    const res = await fetch('/v1/me/notifications/preferences', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ spaceId, category, mode }),
    }).catch(() => null);
    setBusy(null);
    if (res?.ok) {
      const { preferences } = (await res.json()) as { preferences: Prefs['spaces'][number] };
      setSpaces((all) => all.map((s) => (s.space.id === spaceId ? preferences : s)));
      setNote(m.saved);
    } else {
      setNote(m.error);
    }
  }

  return (
    <section className="card" id="avisos-espacios" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{m.title}</h2>
      <p className="hint-text">{m.help}</p>
      {spaces.map(({ space, modes }) => (
        <fieldset key={space.id} className="pref-space">
          <legend>{spaceLabels[space.id] ?? ''}</legend>
          {initial.categories
            .filter((c) => modes[c])
            .map((c) => {
              const fieldId = `${id}-${space.id}-${c}`;
              return (
                <div key={c} className="field pref-row">
                  <label htmlFor={fieldId}>{m.categories[c]}</label>
                  <div className="input-row">
                    <select id={fieldId} value={modes[c]} disabled={busy === `${space.id}:${c}`} onChange={(e) => change(space.id, c, e.target.value as DeliveryMode)}>
                      {DELIVERY_MODES.filter((mode) => !(mode === 'off' && initial.cannotTurnOff.includes(c))).map((mode) => (
                        <option key={mode} value={mode}>
                          {m.modes[mode]}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              );
            })}
        </fieldset>
      ))}
      <p className="hint-text">{m.planNote}</p>
      <p role="status" className="hint-text">
        {note}
      </p>
    </section>
  );
}
