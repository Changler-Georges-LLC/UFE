import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';

/**
 * FR-201: what UFE hands the certified partner, in UFE's own words. No partner's type crosses this line —
 * the domain sees only this shape and the answers below.
 */
export interface EcfForPartner {
  encf: string;
  ecfType: string;
  issuerTaxId: string;
  buyerTaxId: string | null;
  issuedOn: string;
  totalMinor: string;
  itbisMinor: string;
  lines: { description: string; quantityMilli: string; unitPriceMinor: string; amountMinor: string; itbisMinor: string }[];
  /** On a credit note: the e-NCF it modifies, and why. */
  modifiedEncf?: string;
  reason?: string;
}

export type SigningAnswer = { signed: true } | { signed: false; reason: 'certificate_expired'; expiredOn: string };

export type PartnerAnswer =
  | { outcome: 'accepted'; reference: string }
  /** Received, with no answer yet: the authority answers later, and is asked again. */
  | { outcome: 'pending'; reference: string }
  | { outcome: 'rejected'; reference: string; code: string; message: string }
  | { outcome: 'unreachable' };

/** The partner who signs and transmits. Which one is a deployment choice; the domain never knows. */
export abstract class EcfPartner {
  /** False for a stand-in: nothing it answers came from the DGII, and every surface says so. */
  abstract readonly live: boolean;
  /** False when no partner is contracted at all: nothing is drafted, signed, sent or put in contingency. */
  abstract readonly available: boolean;
  /** US-095: whether the authority can be reached through the partner right now. */
  abstract reachable(): Promise<boolean>;
  /** FR-204: the signing certificate's expiry, when the partner holds one. */
  abstract certificate(): Promise<{ expiresOn: string } | null>;
  abstract sign(doc: EcfForPartner): Promise<SigningAnswer>;
  /** FR-200: the same key returns the same answer; the partner never sees a submission twice. */
  abstract submit(key: string, doc: EcfForPartner): Promise<PartnerAnswer>;
  /** US-094: what became of a submission, asked by its key. Unreachable when the partner cannot say. */
  abstract status(key: string): Promise<PartnerAnswer>;
}

/**
 * The stand-in until a partner is contracted (blocker B-02): it signs nothing and sends nothing, and
 * accepts every document with a made-up tracking number. Its answers are deterministic per key.
 */
@Injectable()
export class FakeEcfPartner extends EcfPartner {
  readonly live = false;
  readonly available = true;
  private readonly answers = new Map<string, PartnerAnswer>();

  async reachable(): Promise<boolean> {
    return true;
  }

  /** The stand-in signs nothing, so it holds no certificate. */
  async certificate(): Promise<{ expiresOn: string } | null> {
    return null;
  }

  async sign(): Promise<SigningAnswer> {
    return { signed: true };
  }

  async submit(key: string): Promise<PartnerAnswer> {
    const seen = this.answers.get(key);
    if (seen) return seen;
    const answer: PartnerAnswer = { outcome: 'accepted', reference: `PRUEBA-${createHash('sha256').update(key).digest('hex').slice(0, 12).toUpperCase()}` };
    this.answers.set(key, answer);
    return answer;
  }

  async status(key: string): Promise<PartnerAnswer> {
    return this.answers.get(key) ?? { outcome: 'unreachable' };
  }
}

/**
 * Production until a partner is contracted (B-02): there is no one to sign or transmit, so UFE issues
 * nothing — not even in contingency, which would present a document as legally issued. The stand-in
 * above stays for development and tests only.
 */
export class NoEcfPartner extends EcfPartner {
  readonly live = false;
  readonly available = false;
  async reachable(): Promise<boolean> {
    return false;
  }
  async certificate(): Promise<{ expiresOn: string } | null> {
    return null;
  }
  async sign(): Promise<SigningAnswer> {
    throw new Error('no e-CF partner is contracted');
  }
  async submit(): Promise<PartnerAnswer> {
    return { outcome: 'unreachable' };
  }
  async status(): Promise<PartnerAnswer> {
    return { outcome: 'unreachable' };
  }
}
