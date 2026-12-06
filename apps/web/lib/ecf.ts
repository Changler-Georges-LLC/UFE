import type { EcfState } from '@ufe/shared';

export type { EcfState };

export interface EcfTransitionView {
  seq: number;
  from: EcfState | null;
  to: EcfState;
  actor: 'user' | 'partner';
  attempt: number | null;
  partnerReference: string | null;
  code: string | null;
  message: string | null;
  at: string;
}

/** E19 / US-093: an e-CF as the API returns it — what went for signing and every move since. */
export interface EcfDocumentView {
  id: string;
  saleId: string;
  generation: number;
  encf: string;
  ecfType: string;
  state: EcfState;
  issuedOn: string;
  buyerTaxId: string | null;
  totalMinor: string;
  itbisMinor: string;
  transitions: EcfTransitionView[];
  rejection: { code: string; message: string | null; known: boolean } | null;
  escalated: boolean;
  contingency: { ruleSetId: string; at: string } | null;
  correctsId: string | null;
  reason: string | null;
  corrections: string[];
  reconciliation: { documentMinor: string; postedMinor: string; varianceMinor: string; matched: boolean } | null;
  simulated: boolean;
  createdAt: string;
}

export interface IssuableSale {
  saleId: string;
  reference: string;
  soldOn: string;
  totalMinor: string;
  customerName: string | null;
  blocker: 'buyer_tax_id_required' | null;
}

export interface EcfList {
  documents: EcfDocumentView[];
  issuable: IssuableSale[];
  simulated: boolean;
  /** False when no e-CF provider is contracted: nothing can be issued. */
  available: boolean;
  certificate: { expiresOn: string; expired: boolean; expiresSoon: boolean } | null;
}
