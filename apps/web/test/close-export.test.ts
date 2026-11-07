import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { closeRecordHtml } from '@/lib/close-export';
import { MESSAGES } from '@/lib/i18n';

const statements = JSON.stringify({
  space: { id: 's1', name: 'Colmado <La> "Esquina"', functionalCurrency: 'DOP' },
  month: '2026-10',
  periodStart: '2026-10-01',
  periodEnd: '2026-10-31',
  balanceSheet: {
    assets: [{ code: '1200', name: null, templateKey: 'bank', amountMinor: '50000000' }],
    liabilities: [{ code: '2500', name: 'Préstamo · Banco Popular', templateKey: null, amountMinor: '48500000' }],
    equity: [],
    totals: { assetsMinor: '50000000', liabilitiesMinor: '48500000', equityMinor: '0', retainedMinor: '1500000' },
  },
  incomeStatement: {
    income: [{ code: '4100', name: null, templateKey: 'sales', amountMinor: '3000000' }],
    expenses: [{ code: '5200', name: null, templateKey: 'rent', amountMinor: '1500000' }],
    incomeMinor: '3000000',
    expensesMinor: '1500000',
    resultMinor: '1500000',
  },
});
const hash = createHash('sha256').update(statements).digest('hex');
const close = { id: 'c1', month: '2026-10', periodStart: '2026-10-01', periodEnd: '2026-10-31', statementsHash: hash, closedAt: '2026-11-07T15:00:00Z', closedByUserId: 'u1', reopenedAt: null, reopenReason: null };
const input = {
  close,
  statements,
  changes: [
    {
      entryId: 'e2',
      kind: 'correction' as const,
      entryDate: '2026-11-07',
      recordedAt: '2026-11-07T16:00:00Z',
      description: 'Alquiler <duplicado>',
      amountMinor: '1500000',
      reversalReason: 'duplicate',
      reversalNote: null,
      original: { entryId: 'e1', entryDate: '2026-10-25', description: 'Alquiler de octubre' },
    },
  ],
  reopened: [],
  generatedAt: '2026-11-08T12:00:00Z',
  timezone: 'America/Santo_Domingo',
};
const unescape = (html: string) => html.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

describe('FR-112 the close record, standalone', () => {
  const html = closeRecordHtml(input, MESSAGES.es, 'es');

  it('names every account in words, and states the period, the close and the fingerprint', () => {
    expect(html).toContain('Cierre de octubre de 2026 — Colmado &lt;La&gt; &quot;Esquina&quot;');
    expect(html).toContain(MESSAGES.es.accountNames.bank);
    expect(html).toContain(MESSAGES.es.accountNames.sales);
    expect(html).toContain('Préstamo · Banco Popular');
    expect(html).toContain(hash);
    expect(html).toContain('RD$500,000.00');
    expect(html).toContain('Corrige: Alquiler de octubre del 25 de octubre de 2026');
  });

  it('is one file a third party can open: no script, nothing fetched from elsewhere, what people typed escaped', () => {
    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/(src|href)=/i);
    expect(html).not.toContain('Alquiler <duplicado>');
    expect(html).toContain('Alquiler &lt;duplicado&gt;');
  });

  it('carries the snapshot verbatim, so its SHA-256 can be checked against the fingerprint', () => {
    const embedded = unescape(/<pre>([\s\S]*?)<\/pre>/.exec(html)![1]!);
    expect(embedded).toBe(statements);
    expect(createHash('sha256').update(embedded).digest('hex')).toBe(hash);
  });

  it('reads in every language', () => {
    for (const locale of ['en', 'fr'] as const) {
      const other = closeRecordHtml(input, MESSAGES[locale], locale);
      expect(other).toContain(`<html lang="${locale}">`);
      expect(other).toContain(MESSAGES[locale].periodClose.export.verifyTitle);
    }
  });
});
