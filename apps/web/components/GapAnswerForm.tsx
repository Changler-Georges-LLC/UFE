'use client';

import { GAP_ANSWERS, type GapAnswer } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import type { Messages } from '@/lib/i18n';
import { retirementError } from '@/lib/retirement';

/** US-115 / FR-262: the person's answer to a gap's question — kept as theirs. */
export function GapAnswerForm({ spaceId, from, to, t }: { spaceId: string; from: string; to: string; t: Messages['retirement'] }) {
  const id = useId();
  const router = useRouter();
  const [answer, setAnswer] = useState<GapAnswer>('not_employed');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await fetch(`/v1/spaces/${spaceId}/retirement/gaps`, { method: 'PUT', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ from, to, answer, note: note || null }) }).catch(() => null);
    setBusy(false);
    if (res?.ok) {
      router.refresh();
      return;
    }
    setError(await retirementError(res, t));
  }

  return (
    <details className="dispute-actions">
      <summary>{t.gaps.answer}</summary>
      <form className="stack" onSubmit={submit}>
        <div className="field">
          <label htmlFor={`${id}-answer`}>{t.gaps.answerLabel}</label>
          <div className="input-row">
            <select id={`${id}-answer`} value={answer} onChange={(e) => setAnswer(e.target.value as GapAnswer)}>
              {GAP_ANSWERS.map((a) => (
                <option key={a} value={a}>
                  {t.answers[a]}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="field">
          <label htmlFor={`${id}-note`}>{t.gaps.note}</label>
          <div className="input-row">
            <input id={`${id}-note`} value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
          </div>
        </div>
        <button type="submit" className="btn btn-ghost btn-small" disabled={busy}>
          {t.gaps.save}
        </button>
        {error && (
          <p role="alert" className="notice notice-error">
            {error}
          </p>
        )}
      </form>
    </details>
  );
}
