import type { AccountHolder, ConnectionScope, PaymentConfirmationStatus } from '@ufe/shared';

/**
 * E22: an outside source of facts — a bank, a processor — whoever it is. Each provider says what it
 * can be asked for and how often it is read, and turns a person's consent into a grant UFE keeps.
 */
export interface ProviderInfo {
  key: string;
  name: string;
  /** US-116: a bank holds accounts; a payment provider only reports payments made through it. */
  kind: 'bank' | 'payments';
  /** Shown to the person, so a test provider is never mistaken for a real bank. */
  testMode: boolean;
  scopes: readonly ConnectionScope[];
  /** FR-229: how often it is read. */
  frequency: 'daily';
  /** The provider's own terms version: a change suspends its connections (FR-232, US-105). */
  termsVersion: string;
}

/** One thing a provider supplied, with its own reference — the same fact read twice is one fact. */
export interface SuppliedFact {
  scope: ConnectionScope;
  ref: string;
  /** The provider account it is about, and whose that account is (US-106). */
  accountRef: string;
  holder: AccountHolder;
  payload: Record<string, unknown>;
}

/**
 * FR-264, AC-26.1: this is the whole of what UFE can ask a provider — list, authorize, read. There is no
 * way here to start, change, cancel or retry a payment, and nothing in UFE adds one.
 */
export abstract class ConnectionProviders {
  abstract list(): readonly ProviderInfo[];
  /** Exchanges consent for a grant; the grant is stored apart and never shown. */
  abstract authorize(provider: string, input: { scopes: ConnectionScope[]; expiresAt: Date }): Promise<string>;
  /** Reads what the grant allows — only the scopes asked for, and only accounts of the holder asked for. */
  abstract fetch(provider: string, input: { grant: string; scopes: ConnectionScope[]; holder: AccountHolder; asOf: Date }): Promise<SuppliedFact[]>;
}

/**
 * Development and tests: one pretend bank, no network. One login sees three accounts — two personal
 * (cédula), one business (RNC) — with a balance each per day and transactions daily. Tests may change
 * its terms, act while a read is in flight, or make it `leaky`: answering with every account the login
 * sees, whatever holder was asked for, as a careless provider might.
 */
export class FakeConnectionProviders extends ConnectionProviders {
  private grants = 0;
  termsVersion = '2026-11-01';
  /** Runs after the provider answered and before UFE writes anything (a test's way into the race). */
  duringFetch: (() => Promise<void>) | null = null;
  leaky = false;
  /** Re-sends the day's transactions under new references, as a bank does when a pending item posts (US-108). */
  refSuffix = '';
  /** E24 / FR-250: a card settlement into the business account, with the processor's fee netted from it (off unless a test sets it). */
  settlementFeeMinor: string | null = null;
  /** US-116: what the pretend payment provider says about the day's second payment. */
  secondPaymentStatus: PaymentConfirmationStatus = 'pending';
  list(): readonly ProviderInfo[] {
    return [
      { key: 'fake_bank', name: 'Banco de Prueba', kind: 'bank', testMode: true, scopes: ['accounts', 'balances', 'transactions', 'statements'], frequency: 'daily', termsVersion: this.termsVersion },
      { key: 'fake_payments', name: 'Pagos de Prueba', kind: 'payments', testMode: true, scopes: ['payment_confirmations'], frequency: 'daily', termsVersion: this.termsVersion },
    ];
  }
  async authorize(): Promise<string> {
    return `fake_grant_${++this.grants}`;
  }
  async fetch(provider: string, input: { grant: string; scopes: ConnectionScope[]; holder: AccountHolder; asOf: Date }): Promise<SuppliedFact[]> {
    if (!input.grant.startsWith('fake_grant_')) throw new Error('unknown grant');
    if (provider === 'fake_payments') return this.payments(input);
    const day = input.asOf.toISOString().slice(0, 10);
    const all = [
      { ref: 'acc-1', holder: 'personal' as const, name: 'Cuenta corriente', type: 'checking', last4: '4821', currency: 'DOP', balanceMinor: '4520000' },
      { ref: 'acc-2', holder: 'personal' as const, name: 'Cuenta de ahorro', type: 'savings', last4: '9907', currency: 'DOP', balanceMinor: '12000000' },
      { ref: 'acc-3', holder: 'business' as const, name: 'Cuenta empresarial', type: 'checking', last4: '3310', currency: 'DOP', balanceMinor: '87500000' },
    ];
    const accounts = this.leaky ? all : all.filter((a) => a.holder === input.holder);
    const out: SuppliedFact[] = [];
    const fact = (scope: ConnectionScope, ref: string, a: (typeof all)[number], payload: Record<string, unknown>) => out.push({ scope, ref, accountRef: a.ref, holder: a.holder, payload });
    if (input.scopes.includes('accounts')) for (const a of accounts) fact('accounts', a.ref, a, { name: a.name, type: a.type, last4: a.last4, currency: a.currency });
    if (input.scopes.includes('balances')) for (const a of accounts) fact('balances', `${a.ref}@${day}`, a, { accountRef: a.ref, amountMinor: a.balanceMinor, currency: a.currency, asOf: day });
    if (input.scopes.includes('transactions')) {
      for (const a of accounts) {
        if (a.ref === 'acc-1') {
          fact('transactions', `tx-${day}-1${this.refSuffix}`, a, { accountRef: a.ref, date: day, amountMinor: '-125000', currency: 'DOP', description: 'SUPERMERCADO NACIONAL' });
          fact('transactions', `tx-${day}-2${this.refSuffix}`, a, { accountRef: a.ref, date: day, amountMinor: '-35000', currency: 'DOP', description: 'FARMACIA CAROL' });
        }
        if (a.ref === 'acc-3') fact('transactions', `tx-${day}-3${this.refSuffix}`, a, { accountRef: a.ref, date: day, amountMinor: '2300000', currency: 'DOP', description: 'DEPOSITO CLIENTE' });
        if (a.ref === 'acc-3' && this.settlementFeeMinor) {
          const fee = BigInt(this.settlementFeeMinor);
          fact('transactions', `tx-${day}-4${this.refSuffix}`, a, { accountRef: a.ref, date: day, amountMinor: (1000000n - fee).toString(), feeMinor: fee.toString(), currency: 'DOP', description: 'LIQUIDACION TARJETAS' });
        }
      }
    }
    if (this.duringFetch) await this.duringFetch();
    return out;
  }
  /**
   * US-116: one pretend payment provider — a wallet per holder, and two bill payments a day through each:
   * one the provider confirmed, and one whose status a test sets (pending until it says otherwise). A new
   * status is a new fact under its own reference, so what the provider said before is kept.
   */
  private async payments(input: { scopes: ConnectionScope[]; holder: AccountHolder; asOf: Date }): Promise<SuppliedFact[]> {
    if (!input.scopes.includes('payment_confirmations')) return [];
    const day = input.asOf.toISOString().slice(0, 10);
    const wallets = [
      { ref: 'wal-1', holder: 'personal' as const, payee: 'EDESUR', amountMinor: '245000', second: { payee: 'CLARO', amountMinor: '180000' } },
      { ref: 'wal-2', holder: 'business' as const, payee: 'CAASD', amountMinor: '512000', second: { payee: 'ALTICE', amountMinor: '399000' } },
    ].filter((w) => this.leaky || w.holder === input.holder);
    const out: SuppliedFact[] = [];
    for (const w of wallets) {
      const fact = (n: number, status: PaymentConfirmationStatus, payee: string, amountMinor: string) =>
        out.push({
          scope: 'payment_confirmations',
          ref: `pay-${w.ref}-${day}-${n}:${status}`,
          accountRef: w.ref,
          holder: w.holder,
          payload: { paymentRef: `pay-${w.ref}-${day}-${n}`, status, payee, amountMinor, currency: 'DOP', paidOn: day, confirmationCode: `PP${day.replaceAll('-', '')}${n}${w.ref.slice(-1)}` },
        });
      fact(1, 'confirmed', w.payee, w.amountMinor);
      fact(2, this.secondPaymentStatus, w.second.payee, w.second.amountMinor);
    }
    if (this.duringFetch) await this.duringFetch();
    return out;
  }
}

/** No provider agreement yet (B-04): nothing to connect to, and the API says so plainly. */
export class NoConnectionProviders extends ConnectionProviders {
  list(): readonly ProviderInfo[] {
    return [];
  }
  async authorize(): Promise<string> {
    throw new Error('no connection provider is available');
  }
  async fetch(): Promise<SuppliedFact[]> {
    throw new Error('no connection provider is available');
  }
}
