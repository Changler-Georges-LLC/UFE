import type { DrillDown } from './drilldown.service';

export type CsvLocale = 'es' | 'en' | 'fr';

const HEADERS: Record<CsvLocale, string[]> = {
  es: ['Fecha', 'Descripción', 'Asiento', 'Línea', 'Débito', 'Crédito', 'Saldo', 'Moneda', 'Reverso de', 'Reversado por'],
  en: ['Date', 'Description', 'Entry', 'Line', 'Debit', 'Credit', 'Balance', 'Currency', 'Reverses', 'Reversed by'],
  fr: ['Date', 'Libellé', 'Écriture', 'Ligne', 'Débit', 'Crédit', 'Solde', 'Devise', 'Contrepasse', 'Contrepassée par'],
};

/** Integer minor units as an exact decimal string (2 decimals for DOP), never through a float. */
export function minorToDecimal(minor: string, exponent = 2): string {
  const negative = minor.startsWith('-');
  const digits = (negative ? minor.slice(1) : minor).padStart(exponent + 1, '0');
  return `${negative ? '-' : ''}${digits.slice(0, -exponent)}.${digits.slice(-exponent)}`;
}

/**
 * Text a person typed is neutralised so a spreadsheet never runs it as a formula
 * (CSV injection): a leading = + - @ tab or return gets a quote mark in front.
 */
export function safeText(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

function cell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/** FR-023: the drill-down as a spreadsheet, with the same lines and the same running balance. */
export function drillDownCsv(drill: DrillDown, locale: CsvLocale): string {
  const rows = [
    HEADERS[locale],
    ...drill.lines.map((l) => [
      l.date,
      safeText(l.description),
      l.entryId,
      String(l.lineNo),
      l.direction === 'debit' ? minorToDecimal(l.amountMinor) : '',
      l.direction === 'credit' ? minorToDecimal(l.amountMinor) : '',
      minorToDecimal(l.runningBalanceMinor),
      drill.currency,
      l.reversesEntryId ?? '',
      l.reversedByEntryId ?? '',
    ]),
  ];
  // A byte-order mark lets spreadsheet programs read the accents correctly.
  return '﻿' + rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
}
