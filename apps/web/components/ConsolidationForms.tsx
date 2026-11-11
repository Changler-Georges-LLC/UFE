'use client';

import { type Locale, parseRate, SUPPORTED_CURRENCIES } from '@ufe/shared';
import { useRouter } from 'next/navigation';
import { type FormEvent, useId, useState } from 'react';
import type { GroupView } from '@/lib/consolidation';
import { format, type Messages } from '@/lib/i18n';
import { parseAmountToMinor } from '@/lib/money';

type M = Messages['consolidation'];

async function send(method: string, url: string, payload: unknown): Promise<{ ok: true } | { ok: false; code?: string }> {
  const r = await fetch(url, { method, headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(payload) }).catch(() => null);
  if (r?.ok) return { ok: true };
  return { ok: false, code: ((await r?.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code };
}

const errorText = (code: string | undefined, m: M) => m.errors[(code && code in m.errors ? code : 'generic') as keyof M['errors']];

function Message({ message }: { message: { ok: boolean; text: string } | null }) {
  return <div role="status">{message && <div className={`notice ${message.ok ? 'notice-ok' : 'notice-error'}`}>{message.text}</div>}</div>;
}

/** FR-288, FR-290: businesses the person may read, each with its rate to the presentation currency and its source. */
export function CreateConsolidation({ businesses, m }: { businesses: { id: string; name: string; currency: string }[]; m: M }) {
  const router = useRouter();
  const id = useId();
  const [name, setName] = useState('');
  const [presentation, setPresentation] = useState(businesses[0]?.currency ?? 'DOP');
  const [chosen, setChosen] = useState<Record<string, { on: boolean; rate: string; source: string }>>(Object.fromEntries(businesses.map((b) => [b.id, { on: false, rate: '1', source: '' }])));
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const members = businesses
      .filter((b) => chosen[b.id]?.on)
      .map((b) => {
        const c = chosen[b.id]!;
        return { spaceId: b.id, rate: c.rate.trim(), rateSource: c.source.trim() || (b.currency === presentation ? m.create.sameCurrency : '') };
      });
    if (members.some((x) => parseRate(x.rate) === null || !x.rateSource)) return setMessage({ ok: false, text: m.errors.rate_invalid });
    setBusy(true);
    const res = await send('POST', '/v1/me/consolidations', { name, presentationCurrency: presentation, members });
    setBusy(false);
    if (!res.ok) return setMessage({ ok: false, text: errorText(res.code, m) });
    setMessage(null);
    setName('');
    router.refresh();
  }
  return (
    <form className="card wide-card stack" onSubmit={submit} aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{m.create.title}</h2>
      <Message message={message} />
      <div className="field">
        <label htmlFor={`${id}-name`}>{m.create.name}</label>
        <div className="input-row">
          <input id={`${id}-name`} required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
      </div>
      <div className="field">
        <label htmlFor={`${id}-cur`}>{m.create.currency}</label>
        <div className="input-row">
          <select id={`${id}-cur`} value={presentation} onChange={(e) => setPresentation(e.target.value)}>
            {SUPPORTED_CURRENCIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>
      </div>
      {businesses.map((b) => {
        const c = chosen[b.id]!;
        const set = (patch: Partial<typeof c>) => setChosen({ ...chosen, [b.id]: { ...c, ...patch } });
        return (
          <fieldset key={b.id} className="sharing-members stack">
            <label className="check-field">
              <input type="checkbox" checked={c.on} onChange={(e) => set({ on: e.target.checked })} />
              <span>{format(m.create.include, { name: b.name })}</span>
            </label>
            {c.on && (
              <>
                <div className="field">
                  <label htmlFor={`${id}-${b.id}-rate`}>{format(m.create.rate, { name: b.name, currency: b.currency, presentation })}</label>
                  <div className="input-row">
                    <input id={`${id}-${b.id}-rate`} inputMode="decimal" required value={c.rate} onChange={(e) => set({ rate: e.target.value })} />
                  </div>
                </div>
                <div className="field">
                  <label htmlFor={`${id}-${b.id}-src`}>{m.create.rateSource}</label>
                  <div className="input-row">
                    <input id={`${id}-${b.id}-src`} maxLength={160} value={c.source} placeholder={b.currency === presentation ? m.create.sameCurrency : ''} onChange={(e) => set({ source: e.target.value })} />
                  </div>
                </div>
              </>
            )}
          </fieldset>
        );
      })}
      <button type="submit" className="btn btn-primary" disabled={busy || businesses.filter((b) => chosen[b.id]?.on).length < 2}>
        {busy ? m.create.busy : m.create.submit}
      </button>
    </form>
  );
}

/** FR-290: a business's rate and source, restated. */
export function MemberRate({ groupId, member, m }: { groupId: string; member: GroupView['members'][0]; m: M }) {
  const router = useRouter();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [rate, setRate] = useState(member.rate);
  const [source, setSource] = useState(member.rateSource);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  if (!open)
    return (
      <button type="button" className="btn btn-ghost btn-small" onClick={() => setOpen(true)}>
        {m.rate.title}
      </button>
    );
  return (
    <form
      className="stack"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        const res = await send('PUT', `/v1/me/consolidations/${groupId}/members/${member.spaceId}`, { rate: rate.trim(), rateSource: source.trim() });
        setBusy(false);
        if (!res.ok) return setMessage({ ok: false, text: errorText(res.code, m) });
        setOpen(false);
        router.refresh();
      }}
    >
      <Message message={message} />
      <div className="field">
        <label htmlFor={`${id}-rate`}>{m.create.rate.replace('{name}', member.name ?? '').replace('{currency}', member.functionalCurrency).replace(' → {presentation}', '')}</label>
        <div className="input-row">
          <input id={`${id}-rate`} inputMode="decimal" required value={rate} onChange={(e) => setRate(e.target.value)} />
        </div>
      </div>
      <div className="field">
        <label htmlFor={`${id}-src`}>{m.create.rateSource}</label>
        <div className="input-row">
          <input id={`${id}-src`} required maxLength={160} value={source} onChange={(e) => setSource(e.target.value)} />
        </div>
      </div>
      <button type="submit" className="btn btn-primary btn-small" disabled={busy}>
        {busy ? m.rate.busy : m.rate.submit}
      </button>
    </form>
  );
}

/**
 * FR-289: an elimination between two of the group's businesses — a report adjustment in the presentation
 * currency. Nothing is posted into either business's books.
 */
export function EliminationForm({
  group,
  accountsOf,
  currency,
  locale,
  today,
  m,
}: {
  group: GroupView;
  accountsOf: Record<string, { id: string; label: string }[]>;
  currency: string;
  locale: Locale;
  today: string;
  m: M;
}) {
  const router = useRouter();
  const id = useId();
  const first = group.members[0]?.spaceId ?? '';
  const second = group.members[1]?.spaceId ?? first;
  const [description, setDescription] = useState('');
  const [date, setDate] = useState(today);
  const [amount, setAmount] = useState('');
  const [debit, setDebit] = useState({ entity: first, account: accountsOf[first]?.[0]?.id ?? '' });
  const [credit, setCredit] = useState({ entity: second, account: accountsOf[second]?.[0]?.id ?? '' });
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const nameOf = (spaceId: string) => group.members.find((x) => x.spaceId === spaceId)?.name ?? '—';

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const amountMinor = parseAmountToMinor(amount, locale, currency);
    if (!amountMinor || amountMinor === '0') return setMessage({ ok: false, text: m.errors.validation_failed });
    setBusy(true);
    const res = await send('POST', `/v1/me/consolidations/${group.id}/eliminations`, {
      description,
      effectiveOn: date,
      lines: [
        { entityId: debit.entity, accountId: debit.account, direction: 'debit', amountMinor },
        { entityId: credit.entity, accountId: credit.account, direction: 'credit', amountMinor },
      ],
    });
    setBusy(false);
    if (!res.ok) return setMessage({ ok: false, text: errorText(res.code, m) });
    setMessage(null);
    setDescription('');
    setAmount('');
    router.refresh();
  }

  const side = (key: string, label: string, value: { entity: string; account: string }, set: (v: { entity: string; account: string }) => void) => (
    <fieldset className="sharing-members stack">
      <legend>{label}</legend>
      <div className="field">
        <label htmlFor={`${id}-${key}-e`}>{m.eliminate.entity}</label>
        <div className="input-row">
          <select id={`${id}-${key}-e`} value={value.entity} onChange={(e) => set({ entity: e.target.value, account: accountsOf[e.target.value]?.[0]?.id ?? '' })}>
            {group.members.map((x) => (
              <option key={x.spaceId} value={x.spaceId}>
                {nameOf(x.spaceId)}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="field">
        <label htmlFor={`${id}-${key}-a`}>{m.eliminate.account}</label>
        <div className="input-row">
          <select id={`${id}-${key}-a`} value={value.account} onChange={(e) => set({ ...value, account: e.target.value })}>
            {(accountsOf[value.entity] ?? []).map((a) => (
              <option key={a.id} value={a.id}>
                {a.label}
              </option>
            ))}
          </select>
        </div>
      </div>
    </fieldset>
  );

  return (
    <form className="card wide-card stack" onSubmit={submit} aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{m.eliminate.title}</h2>
      <p className="hint-text">{m.eliminate.help}</p>
      <Message message={message} />
      <div className="field">
        <label htmlFor={`${id}-d`}>{m.eliminate.description}</label>
        <div className="input-row">
          <input id={`${id}-d`} required maxLength={160} value={description} onChange={(e) => setDescription(e.target.value)} />
        </div>
      </div>
      <div className="field">
        <label htmlFor={`${id}-date`}>{m.eliminate.date}</label>
        <div className="input-row">
          <input id={`${id}-date`} type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
        </div>
      </div>
      <div className="field">
        <label htmlFor={`${id}-amount`}>{m.eliminate.amount}</label>
        <div className="input-row">
          <input id={`${id}-amount`} inputMode="decimal" required value={amount} onChange={(e) => setAmount(e.target.value)} />
        </div>
      </div>
      {side('debit', m.eliminate.debit, debit, setDebit)}
      {side('credit', m.eliminate.credit, credit, setCredit)}
      <button type="submit" className="btn btn-primary" disabled={busy || debit.entity === credit.entity}>
        {busy ? m.eliminate.busy : m.eliminate.submit}
      </button>
    </form>
  );
}
