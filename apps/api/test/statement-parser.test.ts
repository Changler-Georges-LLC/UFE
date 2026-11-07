import { describe, expect, it } from 'vitest';
import { parseAmount, parseDate, parseStatement, rowKeys, splitLine, StatementFormatError } from '../src/business/statement-parser';

describe('US-050 statement parser', () => {
  it('reads amounts as banks print them, digit by digit', () => {
    expect(parseAmount('1,234.56')).toBe(123456n);
    expect(parseAmount('1.234,56')).toBe(123456n);
    expect(parseAmount('RD$ 1,234.5')).toBe(123450n);
    expect(parseAmount('-500.00')).toBe(-50000n);
    expect(parseAmount('(500.00)')).toBe(-50000n);
    expect(parseAmount('500.00 DB')).toBe(-50000n);
    expect(parseAmount('500.00-')).toBe(-50000n);
    expect(parseAmount('1,234')).toBe(123400n);
    expect(parseAmount('12')).toBe(1200n);
    for (const bad of ['', 'abc', '1,23,4.00', '12.3.4', 'RD$']) expect(parseAmount(bad)).toBeNull();
  });

  it('reads dates day before month, and refuses impossible ones', () => {
    expect(parseDate('2026-11-03')).toBe('2026-11-03');
    expect(parseDate('03/11/2026')).toBe('2026-11-03');
    expect(parseDate('3/11/26')).toBe('2026-11-03');
    expect(parseDate('03-11-2026')).toBe('2026-11-03');
    for (const bad of ['31/02/2026', '2026/11/03x', 'ayer', '']) expect(parseDate(bad)).toBeNull();
  });

  it('honours quotes and finds the delimiter from the header', () => {
    expect(splitLine('a,"b, c","d ""e"""', ',')).toEqual(['a', 'b, c', 'd "e"']);
    const parsed = parseStatement('Fecha;Descripción;Débito;Crédito;Balance\n01/11/2026;Depósito;;10.000,00;10.000,00\n02/11/2026;"Pago luz; Edesur";1.500,00;;8.500,00\n');
    expect(parsed.rows.map((r) => [r.postedOn, r.description, r.amountMinor, r.balanceMinor])).toEqual([
      ['2026-11-01', 'Depósito', 1000000n, 1000000n],
      ['2026-11-02', 'Pago luz; Edesur', -150000n, 850000n],
    ]);
  });

  it('AC-09.6: names every unreadable row with its line and reason, and keeps the readable ones', () => {
    const csv = [
      'Fecha,Descripcion,Referencia,Monto',
      '01/11/2026,Depósito,A1,5000.00',
      '32/11/2026,Fecha mala,A2,10.00',
      '02/11/2026,Monto malo,A3,diez',
      '03/11/2026,Falta columna',
      '',
      '04/11/2026,Cero,A5,0.00',
      '05/11/2026,Retiro cajero,A6,-2000.00',
    ].join('\r\n');
    const parsed = parseStatement(csv);
    expect(parsed.rows.map((r) => [r.line, r.amountMinor])).toEqual([
      [2, 500000n],
      [8, -200000n],
    ]);
    expect(parsed.unreadable.map((u) => [u.line, u.reason])).toEqual([
      [3, 'date'],
      [4, 'amount'],
      [5, 'columns'],
      [7, 'amount'],
    ]);
    expect(parsed.unreadable[0]!.raw).toBe('32/11/2026,Fecha mala,A2,10.00');
  });

  it('refuses a file it cannot recognise at all', () => {
    expect(() => parseStatement('\n\n')).toThrow(StatementFormatError);
    expect(() => parseStatement('a,b,c\n1,2,3')).toThrow(expect.objectContaining({ code: 'statement_header_unknown' }));
  });

  it('FR-101: keys are stable, and identical rows in one file stay distinct', () => {
    const row = { postedOn: '2026-11-03', description: 'Café', reference: null, amountMinor: -5000n };
    const [a, b] = rowKeys('acc', [row, row]);
    expect(a).not.toBe(b);
    expect(rowKeys('acc', [row, row])).toEqual([a, b]);
    expect(rowKeys('acc', [{ ...row, description: '  CAFÉ ' }])[0]).toBe(a);
    expect(rowKeys('other', [row])[0]).not.toBe(a);
  });
});
