import type { ConnectionScope } from '@ufe/shared';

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
  payload: Record<string, unknown>;
}

export abstract class ConnectionProviders {
  abstract list(): readonly ProviderInfo[];
  /** Exchanges consent for a grant; the grant is stored apart and never shown. */
  abstract authorize(provider: string, input: { scopes: ConnectionScope[]; expiresAt: Date }): Promise<string>;
  /** Reads what the grant allows — only the scopes asked for. */
  abstract fetch(provider: string, input: { grant: string; scopes: ConnectionScope[]; asOf: Date }): Promise<SuppliedFact[]>;
}

/**
 * Development and tests: one pretend bank, no network. Two accounts, a balance each per day, and two
 * transactions a day on the first. Tests may change its terms, or act while a read is in flight.
 */
export class FakeConnectionProviders extends ConnectionProviders {
  private grants = 0;
  termsVersion = '2026-11-01';
  /** Runs after the provider answered and before UFE writes anything (a test's way into the race). */
  duringFetch: (() => Promise<void>) | null = null;
  list(): readonly ProviderInfo[] {
    return [{ key: 'fake_bank', name: 'Banco de Prueba', kind: 'bank', testMode: true, scopes: ['accounts', 'balances', 'transactions', 'statements'], frequency: 'daily', termsVersion: this.termsVersion }];
  }
  async authorize(): Promise<string> {
    return `fake_grant_${++this.grants}`;
  }
  async fetch(_provider: string, input: { grant: string; scopes: ConnectionScope[]; asOf: Date }): Promise<SuppliedFact[]> {
    if (!input.grant.startsWith('fake_grant_')) throw new Error('unknown grant');
    const day = input.asOf.toISOString().slice(0, 10);
    const accounts = [
      { ref: 'acc-1', name: 'Cuenta corriente', type: 'checking', last4: '4821', currency: 'DOP', balanceMinor: '4520000' },
      { ref: 'acc-2', name: 'Cuenta de ahorro', type: 'savings', last4: '9907', currency: 'DOP', balanceMinor: '12000000' },
    ];
    const out: SuppliedFact[] = [];
    if (input.scopes.includes('accounts')) for (const a of accounts) out.push({ scope: 'accounts', ref: a.ref, payload: { name: a.name, type: a.type, last4: a.last4, currency: a.currency } });
    if (input.scopes.includes('balances')) for (const a of accounts) out.push({ scope: 'balances', ref: `${a.ref}@${day}`, payload: { accountRef: a.ref, amountMinor: a.balanceMinor, currency: a.currency, asOf: day } });
    if (input.scopes.includes('transactions')) {
      out.push({ scope: 'transactions', ref: `tx-${day}-1`, payload: { accountRef: 'acc-1', date: day, amountMinor: '-125000', currency: 'DOP', description: 'SUPERMERCADO NACIONAL' } });
      out.push({ scope: 'transactions', ref: `tx-${day}-2`, payload: { accountRef: 'acc-1', date: day, amountMinor: '-35000', currency: 'DOP', description: 'FARMACIA CAROL' } });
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
