import type { Locale } from '@ufe/shared';
import { format, type Messages } from '@/lib/i18n';
import { accountName } from '@/lib/ledger';
import { formatMinor } from '@/lib/money';
import type { ChangeView, CloseView, StatementLine } from '@/lib/periods';

/** What the snapshot holds, as the API stored it at the close. */
interface Snapshot {
  space: { id: string; name: string | null; functionalCurrency: string };
  month: string;
  periodStart: string;
  periodEnd: string;
  balanceSheet: {
    assets: StatementLine[];
    liabilities: StatementLine[];
    equity: StatementLine[];
    totals: { assetsMinor: string; liabilitiesMinor: string; equityMinor: string; retainedMinor: string };
  };
  incomeStatement: { income: StatementLine[]; expenses: StatementLine[]; incomeMinor: string; expensesMinor: string; resultMinor: string };
}

export interface CloseRecordInput {
  close: CloseView;
  /** The snapshot exactly as stored — its SHA-256 is the close's fingerprint. */
  statements: string;
  changes: ChangeView[];
  /** Earlier closes of the same month, reopened, with their reasons. */
  reopened: CloseView[];
  generatedAt: string;
  /** The space's timezone, for the moments the record states. */
  timezone: string;
}

const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/**
 * FR-112: a close record a third party can read without UFE — one self-contained HTML file, no
 * scripts, no outside resources, printable as it is. Every account is named in words; the snapshot
 * is carried verbatim at the end, so anyone can check its SHA-256 against the fingerprint.
 */
export function closeRecordHtml(input: CloseRecordInput, m: Messages, locale: Locale): string {
  const t = m.periodClose;
  const x = t.export;
  const s = JSON.parse(input.statements) as Snapshot;
  const currency = s.space.functionalCurrency;
  const money = (minor: string) => escape(formatMinor(minor, currency, locale));
  const tag = locale === 'es' ? 'es-DO' : locale;
  const day = (iso: string) => new Intl.DateTimeFormat(tag, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso.slice(0, 10)}T00:00:00Z`));
  const moment = (iso: string) => new Intl.DateTimeFormat(tag, { dateStyle: 'long', timeStyle: 'short', timeZone: input.timezone }).format(new Date(iso));
  const monthName = (ym: string) => new Intl.DateTimeFormat(tag, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${ym}-01T00:00:00Z`));
  const business = escape(s.space.name ?? '');
  const rows = (lines: StatementLine[]) =>
    lines.map((l) => `<tr><td class="code">${escape(l.code)}</td><td>${escape(accountName({ name: l.name, templateKey: l.templateKey, code: l.code }, m.accountNames))}</td><td class="n">${money(l.amountMinor)}</td></tr>`).join('');
  const total = (label: string, amount: string) => `<tr class="total"><td></td><td>${escape(label)}</td><td class="n">${money(amount)}</td></tr>`;
  const section = (title: string, lines: StatementLine[], totalLabel: string, amount: string) =>
    `<h3>${escape(title)}</h3><table><thead><tr><th>${escape(x.code)}</th><th>${escape(x.account)}</th><th class="n">${escape(x.amount)}</th></tr></thead><tbody>${rows(lines)}${total(totalLabel, amount)}</tbody></table>`;

  const changes =
    input.changes.length === 0
      ? `<p>${escape(t.changesNone)}</p>`
      : `<table><thead><tr><th>${escape(x.date)}</th><th>${escape(x.change)}</th><th class="n">${escape(x.amount)}</th></tr></thead><tbody>${input.changes
          .map(
            (c) =>
              `<tr><td>${escape(day(c.entryDate))}</td><td>${escape(c.description)} · ${escape(t.changeKinds[c.kind])}${c.reversalReason ? ` · ${escape(t.reversalReasons[c.reversalReason as keyof typeof t.reversalReasons] ?? c.reversalReason)}` : ''}${c.reversalNote ? ` · ${escape(c.reversalNote)}` : ''}${c.original ? `<br><small>${escape(format(t.corrects, { description: c.original.description, date: day(c.original.entryDate) }))}</small>` : ''}</td><td class="n">${money(c.amountMinor)}</td></tr>`,
          )
          .join('')}</tbody></table>`;
  const reopened =
    input.reopened.length === 0
      ? ''
      : `<h2>${escape(t.reopenedTitle)}</h2><ul>${input.reopened
          .map((c) => `<li>${escape(format(t.reopenedRow, { closed: day(c.closedAt), reopened: day(c.reopenedAt ?? c.closedAt) }))} — ${escape(c.reopenReason ?? '')}<br><code>${escape(c.statementsHash)}</code></li>`)
          .join('')}</ul>`;
  const title = format(x.title, { month: monthName(s.month), business: s.space.name ?? '' });

  return `<!doctype html>
<html lang="${locale}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title>
<style>
  body { font: 14px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; color: #111; background: #fff; max-width: 800px; margin: 32px auto; padding: 0 16px; }
  h1 { font-size: 22px; margin: 0 0 4px; } h2 { font-size: 17px; margin: 28px 0 8px; border-bottom: 1px solid #ccc; padding-bottom: 4px; } h3 { font-size: 15px; margin: 18px 0 6px; }
  table { width: 100%; border-collapse: collapse; margin: 4px 0 8px; } th, td { text-align: left; padding: 4px 6px; border-bottom: 1px solid #eee; vertical-align: top; }
  th { font-size: 12px; color: #555; } .n { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; } .code { color: #555; width: 64px; }
  .total td { font-weight: 700; border-top: 1px solid #999; } dl { display: grid; grid-template-columns: max-content 1fr; gap: 4px 16px; margin: 12px 0; } dt { color: #555; }
  code, pre { font: 12px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; overflow-wrap: anywhere; } pre { white-space: pre-wrap; background: #f6f6f6; padding: 12px; border: 1px solid #ddd; }
  .note { color: #555; font-size: 13px; }
  @media print { body { margin: 0; } pre { break-inside: auto; } }
</style>
</head>
<body>
<h1>${escape(title)}</h1>
<p class="note">${escape(x.lead)}</p>
<dl>
  <dt>${escape(x.business)}</dt><dd>${business}</dd>
  <dt>${escape(x.period)}</dt><dd>${escape(day(s.periodStart))} – ${escape(day(s.periodEnd))}</dd>
  <dt>${escape(x.closedAt)}</dt><dd>${escape(moment(input.close.closedAt))}</dd>
  <dt>${escape(x.status)}</dt><dd>${escape(input.close.reopenedAt ? format(x.statusReopened, { date: day(input.close.reopenedAt), reason: input.close.reopenReason ?? '' }) : x.statusClosed)}</dd>
  <dt>${escape(x.currency)}</dt><dd>${escape(currency)}</dd>
  <dt>${escape(x.fingerprint)}</dt><dd><code>${escape(input.close.statementsHash)}</code></dd>
  <dt>${escape(x.generated)}</dt><dd>${escape(moment(input.generatedAt))}</dd>
</dl>

<h2>${escape(format(t.balanceSheet, { date: day(s.periodEnd) }))}</h2>
${section(t.assets, s.balanceSheet.assets, t.total, s.balanceSheet.totals.assetsMinor)}
${section(t.liabilities, s.balanceSheet.liabilities, t.total, s.balanceSheet.totals.liabilitiesMinor)}
${section(t.equity, s.balanceSheet.equity, t.retained, s.balanceSheet.totals.retainedMinor)}

<h2>${escape(format(t.incomeStatement, { month: monthName(s.month) }))}</h2>
${section(t.income, s.incomeStatement.income, t.total, s.incomeStatement.incomeMinor)}
${section(t.expenses, s.incomeStatement.expenses, t.total, s.incomeStatement.expensesMinor)}
<table><tbody>${total(t.result, s.incomeStatement.resultMinor)}</tbody></table>

<h2>${escape(t.changesTitle)}</h2>
<p class="note">${escape(t.changesHelp)}</p>
${changes}
${reopened}

<h2>${escape(x.verifyTitle)}</h2>
<p class="note">${escape(x.verifyHelp)}</p>
<pre>${escape(input.statements)}</pre>
</body>
</html>
`;
}
