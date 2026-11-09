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

export abstract class ConnectionProviders {
  abstract list(): readonly ProviderInfo[];
  /** Exchanges consent for a grant; the grant is stored apart and never shown. */
  abstract authorize(provider: string, input: { scopes: ConnectionScope[]; expiresAt: Date }): Promise<string>;
}

/** Development and tests: one pretend bank, no network. */
export class FakeConnectionProviders extends ConnectionProviders {
  private grants = 0;
  list(): readonly ProviderInfo[] {
    return [{ key: 'fake_bank', name: 'Banco de Prueba', kind: 'bank', testMode: true, scopes: ['accounts', 'balances', 'transactions', 'statements'], frequency: 'daily', termsVersion: '2026-11-01' }];
  }
  async authorize(): Promise<string> {
    return `fake_grant_${++this.grants}`;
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
}
