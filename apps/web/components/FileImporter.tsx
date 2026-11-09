'use client';

import { type Locale, OTHER_INSTITUTION } from '@ufe/shared';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useId, useRef, useState } from 'react';
import { format, type Messages } from '@/lib/i18n';
import { accountName, type LedgerAccount } from '@/lib/ledger';
import { formatMinor } from '@/lib/money';
import { type BatchView, type FilePreview, type Institution, MAPPED_COLUMNS, type Mapping } from '@/lib/notebook';

type M = Messages['fileImport'];

async function call<T>(url: string, body: unknown, key?: string): Promise<{ ok: true; data: T } | { ok: false; code: string | undefined }> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(key ? { 'idempotency-key': key } : {}) },
    credentials: 'same-origin',
    body: JSON.stringify(body),
  }).catch(() => null);
  if (res?.ok) return { ok: true, data: (await res.json()) as T };
  return { ok: false, code: ((await res?.json().catch(() => null)) as { error?: { code?: string } } | null)?.error?.code };
}

/** FR-128: writes chunk after chunk, showing each step; stopping the page loses nothing — the server keeps the place. */
export async function runToEnd(spaceId: string, batch: BatchView, onStep: (b: BatchView) => void): Promise<BatchView | null> {
  let current = batch;
  onStep(current);
  while (current.status !== 'completed') {
    const next = await call<{ batch: BatchView }>(`/v1/spaces/${spaceId}/imports/${current.id}/continue`, {});
    if (!next.ok) return null;
    current = next.data.batch;
    onStep(current);
  }
  return current;
}

/** The result, said exactly: success only when every confirmed row was written (AC-11.6). */
function outcome(b: BatchView, m: M): string {
  const values = { written: String(b.writtenCount), confirmed: String(b.confirmedCount), already: String(b.alreadyRecordedCount) };
  return format(b.writtenCount === b.confirmedCount ? m.done : m.mismatch, values);
}

export function FileImporter({
  spaceId,
  money,
  currency,
  locale,
  m,
  names,
  institutions,
}: {
  spaceId: string;
  institutions: Institution[];
  money: LedgerAccount[];
  currency: string;
  locale: Locale;
  m: M;
  names: Messages['accountNames'];
}) {
  const router = useRouter();
  const id = useId();
  const [account, setAccount] = useState(money.find((a) => a.moneyKind === 'bank')?.id ?? money[0]?.id ?? '');
  const [csv, setCsv] = useState('');
  const [fileName, setFileName] = useState('');
  // US-117: who issued the file. Empty: a spreadsheet of the person's own, read as it always was.
  const [institution, setInstitution] = useState('');
  const [mapping, setMapping] = useState<Mapping | null>(null);
  const [preview, setPreview] = useState<FilePreview | null>(null);
  const [progress, setProgress] = useState<BatchView | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef<string | null>(null);
  const money$ = (minor: string, direction: 'in' | 'out') => formatMinor(direction === 'out' ? `-${minor}` : minor, currency, locale);
  const error = (code: string | undefined) => (code && m.errors[code as keyof typeof m.errors]) || m.errors.generic;

  async function read(withMapping: Mapping | null) {
    setMessage(null);
    setBusy(true);
    const res = await call<{ preview: FilePreview }>(`/v1/spaces/${spaceId}/imports/file/preview`, {
      moneyAccountId: account,
      csv,
      ...(fileName ? { fileName } : {}),
      ...(institution ? { institution } : {}),
      ...(withMapping ? { mapping: withMapping } : {}),
    });
    setBusy(false);
    if (!res.ok) return setMessage({ ok: false, text: error(res.code) });
    setPreview(res.data.preview);
    setMapping(res.data.preview.mapping);
  }

  async function start() {
    if (!preview || !mapping) return;
    key.current ??= crypto.randomUUID();
    setBusy(true);
    const res = await call<{ batch: BatchView }>(
      `/v1/spaces/${spaceId}/imports/file`,
      { moneyAccountId: account, csv, ...(fileName ? { fileName } : {}), ...(institution ? { institution } : {}), mapping },
      key.current,
    );
    if (!res.ok) {
      setBusy(false);
      return setMessage({ ok: false, text: error(res.code) });
    }
    const done = await runToEnd(spaceId, res.data.batch, setProgress);
    setBusy(false);
    key.current = null;
    if (!done) return setMessage({ ok: false, text: m.errors.generic });
    setMessage({ ok: done.writtenCount === done.confirmedCount, text: outcome(done, m) });
    setPreview(null);
    setCsv('');
    router.refresh();
  }

  return (
    <section className="card wide-card" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{m.title}</h2>
      <div role="status">{message && <div className={`notice ${message.ok ? 'notice-ok' : 'notice-error'}`}>{message.text}</div>}</div>
      <div className="field">
        <label htmlFor={`${id}-account`}>{m.account}</label>
        <div className="input-row">
          <select id={`${id}-account`} value={account} onChange={(e) => setAccount(e.target.value)}>
            {money.map((a) => (
              <option key={a.id} value={a.id}>
                {accountName(a, names)}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="field">
        <label htmlFor={`${id}-institution`}>{m.institution}</label>
        <div className="input-row">
          <select
            id={`${id}-institution`}
            value={institution}
            onChange={(e) => {
              setInstitution(e.target.value);
              setPreview(null);
              setMapping(null);
            }}
          >
            <option value="">{m.institutionNone}</option>
            {institutions.map((i) => (
              <option key={i.id} value={i.id}>
                {i.sample ? `${i.name} (${m.sampleTag})` : i.name}
              </option>
            ))}
            <option value={OTHER_INSTITUTION}>{m.institutionOther}</option>
          </select>
        </div>
        <span className="hint-text">{m.institutionHelp}</span>
      </div>
      <div className="field">
        <label htmlFor={`${id}-file`}>{m.file}</label>
        <input
          id={`${id}-file`}
          type="file"
          accept=".csv,.tsv,text/csv,text/tab-separated-values,text/plain"
          onChange={async (e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            setFileName(file.name);
            setCsv(await file.text());
            setPreview(null);
            setMapping(null);
            setProgress(null);
          }}
        />
        <span className="hint-text">{m.fileHelp}</span>
      </div>
      {!preview && (
        <button type="button" className="btn btn-primary" disabled={busy || !csv} onClick={() => read(null)}>
          {busy ? m.reading : m.read}
        </button>
      )}

      {preview && mapping && (
        <>
          {/* US-117 / FR-265: which template read the file, and which version of it. */}
          {preview.template && (
            <div className="notice notice-ok">
              {format(m.templateRead, { name: preview.template.name, version: String(preview.template.version) })}
              {preview.template.status === 'previous' && ` ${m.templatePrevious}`}
            </div>
          )}
          {/* FR-266 / AC-26.2: no template reads it — why, and the two ways in that remain. */}
          {preview.fallback && (
            <div className="notice notice-info stack">
              <p>{m.fallback[preview.fallback.reason]}</p>
              <div className="confirm-actions">
                <a href={`#${id}-mapping`} className="btn btn-ghost btn-small">
                  {m.fallbackCsv}
                </a>
                <Link href="/cuaderno" className="btn btn-ghost btn-small">
                  {m.manual}
                </Link>
              </div>
            </div>
          )}
          {/* FR-268: what the import will record about how sure the reading was. */}
          {preview.confidence && <p className="hint-text">{format(m.confidenceLabel, { confidence: m.confidence[preview.confidence] })}</p>}
          {/* US-061: the person confirms what each column holds before anything is read for real. */}
          <h3 id={`${id}-mapping`}>{m.mappingTitle}</h3>
          <p className="hint-text">{m.mappingHelp}</p>
          <div className="mapping-grid">
            {MAPPED_COLUMNS.map((c) => (
              <div key={c} className="field">
                <label htmlFor={`${id}-${c}`}>{m.columns[c]}</label>
                <div className="input-row">
                  <select
                    id={`${id}-${c}`}
                    value={mapping[c] ?? ''}
                    onChange={(e) => {
                      const next = { ...mapping };
                      if (e.target.value === '') delete next[c];
                      else next[c] = Number(e.target.value);
                      setMapping(next);
                    }}
                  >
                    <option value="">{m.none}</option>
                    {preview.header.map((h, i) => (
                      <option key={i} value={i}>
                        {h || `#${i + 1}`}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            ))}
          </div>
          <button type="button" className="btn btn-ghost btn-small" disabled={busy} onClick={() => read(mapping)}>
            {m.reread}
          </button>

          {preview.mappingComplete && (
            <>
              <h3>{m.sampleTitle}</h3>
              <ul className="entries">
                {preview.sample.slice(0, 8).map((r) => (
                  <li key={r.line} className="entry-row">
                    <span className="entry-main">
                      <span className="person-name">{r.description}</span>
                      <span className="hint-text">{r.date}</span>
                    </span>
                    <span className="num entry-amount">{money$(r.amountMinor, r.direction)}</span>
                  </li>
                ))}
              </ul>
              <p className="hint-text">
                {format(m.counts, {
                  new: String(preview.counts.new),
                  already: String(preview.counts.alreadyRecorded),
                  refused: String(preview.counts.refused),
                  unreadable: String(preview.counts.unreadable),
                })}
              </p>
              {preview.counts.possibleDuplicates > 0 && <p className="hint-text">{format(m.duplicates, { count: String(preview.counts.possibleDuplicates) })}</p>}
            </>
          )}
          {/* FR-129 / AC-11.7: each unreadable line named, and a way to enter it by hand. */}
          {preview.unreadable.length > 0 && (
            <>
              <h3>{m.unreadableTitle}</h3>
              <ul className="entries">
                {preview.unreadable.slice(0, 50).map((u) => (
                  <li key={u.line} className="entry-row">
                    <span className="entry-main">
                      <span className="person-name budget-over">{format(m.unreadableLine, { line: String(u.line), reason: m.reasons[u.reason] })}</span>
                      <code className="statement-raw">{u.raw}</code>
                    </span>
                  </li>
                ))}
              </ul>
              <Link href="/cuaderno" className="btn btn-ghost btn-small">
                {m.manual}
              </Link>
            </>
          )}
          {preview.refused.length > 0 && (
            <>
              <h3>{m.refusedTitle}</h3>
              <ul className="entries">
                {preview.refused.slice(0, 50).map((r) => (
                  <li key={r.line} className="entry-row">
                    <span className="hint-text budget-over">{format(m.refusedLine, { line: String(r.line), reason: m.refusedReasons[r.reason] })}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
          {preview.mappingComplete && (
            <button type="button" className="btn btn-primary btn-block" disabled={busy || preview.counts.new + preview.counts.alreadyRecorded === 0} onClick={start}>
              {busy ? m.importing : format(m.import, { count: String(preview.counts.new) })}
            </button>
          )}
        </>
      )}
      {/* FR-128: progress, visible. */}
      {progress && progress.status !== 'completed' && (
        <div className="stack">
          <progress max={progress.progress.total} value={progress.progress.done} />
          <p className="hint-text">{format(m.progress, { done: String(progress.progress.done), total: String(progress.progress.total) })}</p>
        </div>
      )}
    </section>
  );
}

/** FR-128: an import left part-way, picked up where it stopped. */
export function ResumeImport({ spaceId, batch, m }: { spaceId: string; batch: BatchView; m: M }) {
  const router = useRouter();
  const [current, setCurrent] = useState(batch);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  return (
    <li className="entry-row">
      <span className="entry-main">
        <span className="person-name">{format(m.runningRow, { name: current.fileName ?? m.unnamed, done: String(current.progress.done), total: String(current.progress.total) })}</span>
        <progress max={current.progress.total} value={current.progress.done} />
        {message && <span className="hint-text">{message}</span>}
      </span>
      {current.status !== 'completed' && (
        <button
          type="button"
          className="btn btn-ghost btn-small"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            const done = await runToEnd(spaceId, current, setCurrent);
            setBusy(false);
            setMessage(done ? outcome(done, m) : m.errors.generic);
            router.refresh();
          }}
        >
          {busy ? m.importing : m.continue}
        </button>
      )}
    </li>
  );
}
