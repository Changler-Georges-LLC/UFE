import type { AccountHolder, ConnectionScope } from '@ufe/shared';

/**
 * E22: an outside source of facts — a bank, a processor — whoever it is. Each provider says what it
 * can be asked for and how often it is read, and turns a person's consent into a grant UFE keeps.
 */
export interface ProviderInfo {
  key: string;
  name: string;
  kind: 'bank';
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
  list(): readonly ProviderInfo[] {
    return [{ key: 'fake_bank', name: 'Banco de Prueba', kind: 'bank', testMode: true, scopes: ['accounts', 'balances', 'transactions', 'statements'], frequency: 'daily', termsVersion: this.termsVersion }];
  }
  async authorize(): Promise<string> {
    return `fake_grant_${++this.grants}`;
  }
  async fetch(_provider: string, input: { grant: string; scopes: ConnectionScope[]; holder: AccountHolder; asOf: Date }): Promise<SuppliedFact[]> {
    if (!input.grant.startsWith('fake_grant_')) throw new Error('unknown grant');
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
      }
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
