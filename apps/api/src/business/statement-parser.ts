import { createHash } from 'node:crypto';

/**
 * US-050 / FR-100, FR-104: reads a bank statement exported as CSV. Each readable row becomes a dated,
 * signed movement (into the account positive); each unreadable one is named by its line and why, never
 * dropped quietly. No floating point: amounts are read digit by digit into minor units.
 */

export type UnreadableReason = 'columns' | 'date' | 'amount';

export interface ParsedRow {
  /** 1-based line number in the file, so the owner can find it. */
  line: number;
  postedOn: string;
  description: string;
  reference: string | null;
  amountMinor: bigint;
  /** The running balance the bank printed, when the file has one. */
  balanceMinor: bigint | null;
}

export interface UnreadableRow {
  line: number;
  reason: UnreadableReason;
  raw: string;
}

export interface ParsedStatement {
  rows: ParsedRow[];
  unreadable: UnreadableRow[];
}

export class StatementFormatError extends Error {
  constructor(readonly code: 'statement_empty' | 'statement_header_unknown') {
    super(code);
  }
}

type Column = 'date' | 'description' | 'reference' | 'amount' | 'out' | 'in' | 'balance';

/** Header names as Dominican banks and spreadsheets write them, folded to plain lowercase ASCII. */
const HEADERS: Record<Column, readonly string[]> = {
  date: ['fecha', 'date', 'fecha transaccion', 'fecha de transaccion', 'fecha valor', 'fecha posteo', 'posted', 'posting date', 'transaction date'],
  description: ['descripcion', 'description', 'concepto', 'detalle', 'details', 'memo', 'narrative', 'transaccion'],
  reference: ['referencia', 'reference', 'ref', 'no. referencia', 'numero', 'documento', 'no. documento', 'cheque'],
  amount: ['monto', 'importe', 'amount', 'valor'],
  out: ['debito', 'debitos', 'debit', 'retiro', 'retiros', 'cargo', 'cargos', 'withdrawal', 'withdrawals'],
  in: ['credito', 'creditos', 'credit', 'deposito', 'depositos', 'abono', 'abonos', 'deposit', 'deposits'],
  balance: ['balance', 'saldo', 'running balance', 'balance disponible'],
};

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');

/** Splits one CSV line, honouring double quotes ("" inside quotes is a quote). */
export function splitLine(line: string, delimiter: string): string[] {
  const out: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delimiter) {
      out.push(cell);
      cell = '';
    } else cell += ch;
  }
  out.push(cell);
  return out.map((c) => c.trim());
}

/**
 * An amount as a bank prints it: "1,234.56", "-500.00", "(500.00)", "RD$ 1.234,56", "500.00 DB".
 * The last "." or "," followed by one or two digits is the decimal mark; anything else is grouping.
 */
export function parseAmount(text: string): bigint | null {
  let s = text.trim();
  if (s === '') return null;
  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1);
  }
  if (/\s*(db|dr)$/i.test(s)) {
    negative = true;
    s = s.replace(/\s*(db|dr)$/i, '');
  } else s = s.replace(/\s*(cr)$/i, '');
  s = s.replace(/^(rd\$|us\$|dop|usd|\$)\s*/i, '').trim();
  if (s.startsWith('-')) {
    negative = !negative;
    s = s.slice(1).trim();
  } else if (s.endsWith('-')) {
    negative = !negative;
    s = s.slice(0, -1).trim();
  }
  s = s.replace(/^(rd\$|us\$|\$)\s*/i, '');
  if (!/^[0-9][0-9.,\s]*$/.test(s)) return null;
  s = s.replace(/\s/g, '');
  const decimal = /[.,](\d{1,2})$/.exec(s);
  let whole = s;
  let cents = '00';
  if (decimal) {
    whole = s.slice(0, decimal.index);
    cents = decimal[1]!.padEnd(2, '0');
  }
  // What is left may only be digits with grouping marks of exactly three digits.
  if (!/^\d{1,3}([.,]\d{3})*$|^\d+$/.test(whole)) return null;
  const minor = BigInt(whole.replace(/[.,]/g, '') + cents);
  return negative ? -minor : minor;
}

/** A date as a Dominican bank prints it: 2026-11-03, 03/11/2026, 3/11/26, 03-11-2026. Day before month. */
export function parseDate(text: string): string | null {
  const s = text.trim();
  let y: number, m: number, d: number;
  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (match) [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  else {
    match = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(s);
    if (!match) return null;
    [d, m, y] = [Number(match[1]), Number(match[2]), Number(match[3])];
    if (y < 100) y += 2000;
  }
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return date.toISOString().slice(0, 10);
}

/** Which column holds what, by position; a file read with no mapping gets one from its header. */
export type ColumnMapping = Partial<Record<Column, number>>;
export const COLUMNS: readonly Column[] = ['date', 'description', 'reference', 'amount', 'out', 'in', 'balance'];

export interface Table {
  delimiter: string;
  /** The header as written, so the person can map columns by the names they know. */
  header: string[];
  /** 0-based index of the header line among the file's lines. */
  headerAt: number;
  lines: string[];
}

/** The file's lines, its delimiter (guessed from the header) and its header row. */
export function readTable(text: string): Table {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const headerAt = lines.findIndex((l) => l.trim() !== '');
  if (headerAt < 0) throw new StatementFormatError('statement_empty');
  const headerLine = lines[headerAt]!;
  const delimiter = [';', '\t', ','].reduce((best, d) => (headerLine.split(d).length > headerLine.split(best).length ? d : best), ',');
  return { delimiter, header: splitLine(headerLine, delimiter), headerAt, lines };
}

/** Columns recognised by their header names, in Spanish or English. */
export function detectColumns(header: string[]): ColumnMapping {
  const folded = header.map(fold);
  const at: ColumnMapping = {};
  for (const col of COLUMNS) {
    const i = folded.findIndex((h) => HEADERS[col].includes(h));
    if (i >= 0) at[col] = i;
  }
  return at;
}

/** A mapping can read a file only with a date, a description and an amount (or money in and out). */
export function mappingComplete(at: ColumnMapping): boolean {
  return at.date !== undefined && at.description !== undefined && (at.amount !== undefined || at.out !== undefined || at.in !== undefined);
}

/** FR-104 / FR-129: every row read with the mapping; each one that cannot be read is named by its line. */
export function parseTable(table: Table, at: ColumnMapping): ParsedStatement {
  if (!mappingComplete(at)) throw new StatementFormatError('statement_header_unknown');
  const width = Math.max(...COLUMNS.map((c) => at[c] ?? -1)) + 1;
  const rows: ParsedRow[] = [];
  const unreadable: UnreadableRow[] = [];
  for (let i = table.headerAt + 1; i < table.lines.length; i++) {
    const raw = table.lines[i]!;
    if (raw.trim() === '') continue;
    const line = i + 1;
    const cells = splitLine(raw, table.delimiter);
    if (cells.length < Math.max(width, table.header.length)) {
      unreadable.push({ line, reason: 'columns', raw });
      continue;
    }
    const postedOn = parseDate(cells[at.date!]!);
    if (!postedOn) {
      unreadable.push({ line, reason: 'date', raw });
      continue;
    }
    let amount: bigint | null;
    if (at.amount !== undefined) amount = parseAmount(cells[at.amount]!);
    else {
      const out = at.out !== undefined && cells[at.out] ? parseAmount(cells[at.out]!) : 0n;
      const inn = at.in !== undefined && cells[at.in] ? parseAmount(cells[at.in]!) : 0n;
      amount = out === null || inn === null ? null : inn - (out < 0n ? -out : out);
    }
    if (amount === null || amount === 0n) {
      unreadable.push({ line, reason: 'amount', raw });
      continue;
    }
    const balanceText = at.balance !== undefined ? cells[at.balance]! : '';
    rows.push({
      line,
      postedOn,
      description: cells[at.description!]!.replace(/\s+/g, ' ').slice(0, 200) || '—',
      reference: at.reference !== undefined && cells[at.reference] ? cells[at.reference]!.slice(0, 60) : null,
      amountMinor: amount,
      balanceMinor: balanceText ? parseAmount(balanceText) : null,
    });
  }
  return { rows, unreadable };
}

export function parseStatement(text: string): ParsedStatement {
  const table = readTable(text);
  return parseTable(table, detectColumns(table.header));
}

/**
 * FR-101: one key per row, the same however often the statement is imported. Identical rows in one
 * file (two RD$50 coffees on the same day) are told apart by their occurrence, so neither is lost.
 */
export function rowKeys(accountId: string, rows: Pick<ParsedRow, 'postedOn' | 'description' | 'reference' | 'amountMinor'>[]): string[] {
  const seen = new Map<string, number>();
  return rows.map((r) => {
    const base = JSON.stringify([accountId, r.postedOn, r.amountMinor.toString(), fold(r.description), r.reference ? fold(r.reference) : null]);
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return createHash('sha256').update(`${base}#${n}`).digest('hex');
  });
}
