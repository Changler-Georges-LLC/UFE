/**
 * US-076: how UFE charges a card, whoever the processor. A provider turns the token its own card form
 * produced into a reusable mandate, and charges that mandate — never seeing a card number in UFE.
 * Every charge carries an idempotency key, so a retried charge is the same charge.
 */
export interface Mandate {
  provider: string;
  ref: string;
  brand: string;
  last4: string;
}

export type ChargeOutcome = { status: 'succeeded'; providerRef: string } | { status: 'failed'; providerRef: string | null; reason: string };

export abstract class PaymentProvider {
  abstract readonly name: string;
  /** Whether charges are pretend: shown to the person, so a test card is never mistaken for a real one. */
  abstract readonly testMode: boolean;
  /** The token from the provider's card form, as a mandate; null when the card is refused. */
  abstract attach(token: string): Promise<Mandate | null>;
  abstract charge(input: { mandate: Mandate; amountMinor: bigint; currency: string; idempotencyKey: string; description: string }): Promise<ChargeOutcome>;
}

/**
 * The provider for development and tests: no network, no money. `fake_ok_*` tokens attach and charge;
 * `fake_decline_*` attach but every charge fails; anything else is refused at attach. A repeated
 * idempotency key returns the first outcome, as a real processor does.
 */
export class FakePaymentProvider extends PaymentProvider {
  readonly name = 'fake';
  readonly testMode = true;
  readonly charges: { key: string; amountMinor: bigint; outcome: ChargeOutcome }[] = [];

  async attach(token: string): Promise<Mandate | null> {
    const m = /^fake_(ok|decline)_(\d{4})$/.exec(token);
    return m ? { provider: this.name, ref: token, brand: 'Prueba', last4: m[2]! } : null;
  }

  async charge(input: { mandate: Mandate; amountMinor: bigint; idempotencyKey: string }): Promise<ChargeOutcome> {
    const seen = this.charges.find((c) => c.key === input.idempotencyKey);
    if (seen) return seen.outcome;
    const outcome: ChargeOutcome = input.mandate.ref.startsWith('fake_ok_')
      ? { status: 'succeeded', providerRef: `fake_ch_${this.charges.length + 1}` }
      : { status: 'failed', providerRef: null, reason: 'card_declined' };
    this.charges.push({ key: input.idempotencyKey, amountMinor: input.amountMinor, outcome });
    return outcome;
  }
}

/** No provider connected: nothing can be charged, and the API says so plainly. */
export class NoPaymentProvider extends PaymentProvider {
  readonly name = 'none';
  readonly testMode = false;
  async attach(): Promise<Mandate | null> {
    throw new Error('no payment provider is connected');
  }
  async charge(): Promise<ChargeOutcome> {
    throw new Error('no payment provider is connected');
  }
}
