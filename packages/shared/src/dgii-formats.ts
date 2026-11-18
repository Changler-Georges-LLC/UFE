/**
 * The DGII's data formats 606 (costs and expenses) and 607 (sales), as Norma General 07-2018 lays them
 * out in its Annexes A and B: a header line `606|RNC|AAAAMM|count` (or 607), then one line per comprobante,
 * fields separated by pipes, dates as AAAAMMDD, amounts with a decimal point. A field that does not apply is
 * left empty. The file is a draft to check with the DGII's own tool before sending it.
 */

export const DGII_FORMATS = ['606', '607'] as const;
export type DgiiFormat = (typeof DGII_FORMATS)[number];

/** Anexo A, Tabla de Costos y Gastos. */
export const PURCHASE_TYPES = {
  '01': 'personnel',
  '02': 'work_supplies_services',
  '03': 'leases',
  '04': 'fixed_asset_expenses',
  '05': 'representation',
  '06': 'other_deductions',
  '07': 'financial',
  '08': 'extraordinary',
  '09': 'cost_of_sales',
  '10': 'asset_acquisitions',
  '11': 'insurance',
} as const;
export type PurchaseTypeCode = keyof typeof PURCHASE_TYPES;

/** Anexo A, Tabla de Forma de pagos. */
export const PAYMENT_FORMS = { '01': 'cash', '02': 'cheque_transfer_deposit', '03': 'card', '04': 'credit', '05': 'barter', '06': 'credit_notes', '07': 'mixed' } as const;
export type PaymentFormCode = keyof typeof PAYMENT_FORMS;

/** Anexo B, Tabla de tipos de Ingresos. */
export const INCOME_TYPES = { '01': 'operations', '02': 'financial', '03': 'extraordinary', '04': 'leases', '05': 'depreciable_asset_sale', '06': 'other' } as const;
export type IncomeTypeCode = keyof typeof INCOME_TYPES;

/** Art. 4: consumer invoices go in the 607 only from this amount, with the buyer's identity. */
export const CONSUMER_607_THRESHOLD_MINOR = 5_000_000n;

/** 1 for an RNC (9 digits), 2 for a cédula (11). */
export function idType(taxId: string): '1' | '2' {
  return taxId.length === 9 ? '1' : '2';
}

/** Minor units as the format writes money: a point before the cents, no thousands separator. */
export function dgiiAmount(minor: bigint | null): string {
  if (minor === null) return '';
  const neg = minor < 0n;
  const abs = neg ? -minor : minor;
  return `${neg ? '-' : ''}${abs / 100n}.${(abs % 100n).toString().padStart(2, '0')}`;
}

/** An ISO date as AAAAMMDD; empty when there is none. */
export function dgiiDate(iso: string | null): string {
  return iso ? iso.replaceAll('-', '') : '';
}

export interface Line606 {
  supplierTaxId: string;
  purchaseType: PurchaseTypeCode;
  ncf: string;
  modifiedNcf: string | null;
  issuedOn: string;
  paidOn: string | null;
  servicesMinor: bigint;
  goodsMinor: bigint;
  itbisMinor: bigint;
  paymentForm: PaymentFormCode;
}

/** Anexo A, the 23 detail fields in order. Withholdings and perceptions UFE does not record stay empty. */
export function line606(l: Line606): string {
  return [
    l.supplierTaxId,
    idType(l.supplierTaxId),
    l.purchaseType,
    l.ncf,
    l.modifiedNcf ?? '',
    dgiiDate(l.issuedOn),
    dgiiDate(l.paidOn),
    dgiiAmount(l.servicesMinor),
    dgiiAmount(l.goodsMinor),
    dgiiAmount(l.servicesMinor + l.goodsMinor),
    dgiiAmount(l.itbisMinor),
    '', // 12 ITBIS retenido
    '', // 13 ITBIS sujeto a proporcionalidad
    '', // 14 ITBIS llevado al costo
    dgiiAmount(l.itbisMinor), // 15 ITBIS por adelantar: facturado minus llevado al costo
    '', // 16 ITBIS percibido (not enabled)
    '', // 17 tipo de retención ISR
    '', // 18 monto retención renta
    '', // 19 ISR percibido (not enabled)
    '', // 20 impuesto selectivo
    '', // 21 otros impuestos/tasas
    '', // 22 propina legal
    l.paymentForm,
  ].join('|');
}

export interface Line607 {
  customerTaxId: string;
  ncf: string;
  modifiedNcf: string | null;
  incomeType: IncomeTypeCode;
  issuedOn: string;
  netMinor: bigint;
  itbisMinor: bigint;
  /** How it was paid, tax included (fields 17–23). */
  cashMinor: bigint;
  bankMinor: bigint;
  cardMinor: bigint;
  creditMinor: bigint;
}

/** Anexo B, the 23 detail fields in order. */
export function line607(l: Line607): string {
  const amt = (m: bigint) => (m === 0n ? '' : dgiiAmount(m));
  return [
    l.customerTaxId,
    idType(l.customerTaxId),
    l.ncf,
    l.modifiedNcf ?? '',
    l.incomeType,
    dgiiDate(l.issuedOn),
    '', // 7 fecha de retención
    dgiiAmount(l.netMinor),
    dgiiAmount(l.itbisMinor),
    '', // 10 ITBIS retenido por terceros
    '', // 11 ITBIS percibido (not enabled)
    '', // 12 retención de renta por terceros
    '', // 13 ISR percibido (not enabled)
    '', // 14 impuesto selectivo
    '', // 15 otros impuestos
    '', // 16 propina legal
    amt(l.cashMinor),
    amt(l.bankMinor),
    amt(l.cardMinor),
    amt(l.creditMinor),
    '', // 21 bonos o certificados de regalo
    '', // 22 permuta
    '', // 23 otras formas
  ].join('|');
}

/** The whole file: the header line, then the details, each line ended with CRLF as Windows tools expect. */
export function dgiiFile(format: DgiiFormat, taxId: string, period: string, lines: readonly string[]): string {
  return [`${format}|${taxId}|${period.replace('-', '')}|${lines.length}`, ...lines].join('\r\n') + '\r\n';
}
