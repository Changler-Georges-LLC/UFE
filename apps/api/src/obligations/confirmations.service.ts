import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { type PaymentConfirmationStatus, PROVIDER_VERIFIED } from '@ufe/shared';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { connectionFacts, obligationInstances, User } from '../db/schema';
import { addDays } from '../income/schedule';
import { isUniqueViolation } from '../ledger/ledger.service';
import { SpacesService } from '../spaces/spaces.service';
import { instancesBetween, isOpen } from './instances';
import { ObligationsService } from './obligations.service';

/** How far either side of a payment's date a bill it might have paid is looked for. */
const CANDIDATE_WINDOW_DAYS = 45;

interface Payload {
  paymentRef: string;
  status: PaymentConfirmationStatus;
  payee: string;
  amountMinor: string;
  currency: string;
  paidOn: string;
  confirmationCode?: string;
}

/**
 * US-116: one payment as its provider reported it — its latest status, and every status before it. Only a
 * confirmed one carries the provider-verified label, and only a confirmed one can be recorded (FR-269).
 */
export interface PaymentConfirmation {
  /** The fact carrying the latest status: what a recording points at. */
  id: string;
  connectionId: string;
  provider: string;
  accountRef: string;
  paymentRef: string;
  payee: string;
  amountMinor: string;
  currency: string;
  paidOn: string;
  confirmationCode: string | null;
  status: PaymentConfirmationStatus;
  label: typeof PROVIDER_VERIFIED | null;
  reportedAt: string;
  /** Everything the provider said about this payment, oldest first. */
  history: { status: PaymentConfirmationStatus; reportedAt: string }[];
  /** The bill it was recorded against, once it was. */
  recorded: { obligationId: string; scheduledOn: string; spendId: string | null } | null;
  /** Open bills it may have paid, closest first — the same amount first. Empty unless it can be recorded. */
  candidates: { obligationId: string; scheduledOn: string; dueOn: string; payee: string; amountMinor: string; sameAmount: boolean }[];
}

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

const daysApart = (a: string, b: string) => Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000;

/**
 * E26 / US-116 / FR-264: confirmations a payment provider sent, recorded against the bills they paid.
 * UFE only listens: there is no route, method or job here — or anywhere — that starts, changes, cancels
 * or retries a payment (AC-26.1).
 */
@Injectable()
export class PaymentConfirmationsService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
    private readonly obligations: ObligationsService,
  ) {}

  async list(userId: string, spaceId: string): Promise<PaymentConfirmation[]> {
    const space = await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(this.clock.now());
    const facts = await this.db
      .select()
      .from(connectionFacts)
      .where(and(eq(connectionFacts.spaceId, spaceId), eq(connectionFacts.scope, 'payment_confirmations')))
      .orderBy(asc(connectionFacts.fetchedAt), asc(connectionFacts.providerRef));
    if (facts.length === 0) return [];
    // One payment, many reports: grouped by connection and the provider's payment reference.
    const byPayment = new Map<string, typeof facts>();
    for (const f of facts) {
      const key = `${f.connectionId}:${(f.payload as unknown as Payload).paymentRef}`;
      byPayment.set(key, [...(byPayment.get(key) ?? []), f]);
    }
    const used = await this.db
      .select({ factId: obligationInstances.confirmationFactId, obligationId: obligationInstances.obligationId, dueOn: obligationInstances.dueOn, spendId: obligationInstances.spendId })
      .from(obligationInstances)
      .where(
        and(
          eq(obligationInstances.spaceId, spaceId),
          inArray(
            obligationInstances.confirmationFactId,
            facts.map((f) => f.id),
          ),
        ),
      );
    const out: PaymentConfirmation[] = [];
    for (const reports of byPayment.values()) {
      const last = reports[reports.length - 1]!;
      const p = last.payload as unknown as Payload;
      const rec = used.find((u) => reports.some((r) => r.id === u.factId));
      out.push({
        id: last.id,
        connectionId: last.connectionId,
        provider: last.provider,
        accountRef: last.accountRef,
        paymentRef: p.paymentRef,
        payee: p.payee,
        amountMinor: String(p.amountMinor),
        currency: p.currency,
        paidOn: p.paidOn,
        confirmationCode: p.confirmationCode ?? null,
        status: p.status,
        label: p.status === 'confirmed' ? PROVIDER_VERIFIED : null,
        reportedAt: last.fetchedAt.toISOString(),
        history: reports.map((r) => ({ status: (r.payload as unknown as Payload).status, reportedAt: r.fetchedAt.toISOString() })),
        recorded: rec ? { obligationId: rec.obligationId, scheduledOn: rec.dueOn, spendId: rec.spendId } : null,
        candidates: [],
      });
    }
    const recordable = out.filter((c) => c.status === 'confirmed' && !c.recorded);
    if (recordable.length) {
      const dates = recordable.map((c) => c.paidOn).sort();
      const open = (await instancesBetween(this.db, spaceId, addDays(dates[0]!, -CANDIDATE_WINDOW_DAYS), addDays(dates[dates.length - 1]!, CANDIDATE_WINDOW_DAYS), today)).filter(isOpen);
      for (const c of recordable) {
        c.candidates = open
          .filter((i) => daysApart(i.dueOn, c.paidOn) <= CANDIDATE_WINDOW_DAYS)
          .map((i) => ({ obligationId: i.obligationId, scheduledOn: i.scheduledOn, dueOn: i.dueOn, payee: i.payee, amountMinor: i.amountMinor, sameAmount: i.amountMinor === c.amountMinor }))
          .sort((a, b) => {
            const named = (x: typeof a) => (fold(x.payee).includes(fold(c.payee)) || fold(c.payee).includes(fold(x.payee)) ? 0 : 1);
            return Number(b.sameAmount) - Number(a.sameAmount) || named(a) - named(b) || daysApart(a.dueOn, c.paidOn) - daysApart(b.dueOn, c.paidOn);
          });
      }
    }
    return out.sort((a, b) => b.paidOn.localeCompare(a.paidOn) || a.paymentRef.localeCompare(b.paymentRef));
  }

  /**
   * FR-264: records a confirmed payment against the bill it paid — the amount and date are the provider's,
   * not retyped. Refused while the provider's latest word on it is anything but confirmed (FR-269).
   */
  async record(actor: User, spaceId: string, factId: string, input: { obligationId: string; scheduledOn: string; paymentAccountId?: string }) {
    await this.spaces.requirePermission(actor.id, spaceId, 'ledger.post');
    const [fact] = await this.db
      .select()
      .from(connectionFacts)
      .where(and(eq(connectionFacts.id, factId), eq(connectionFacts.spaceId, spaceId), eq(connectionFacts.scope, 'payment_confirmations')));
    if (!fact) throw new AppError(HttpStatus.NOT_FOUND, 'confirmation_not_found', 'No such payment confirmation in this space.');
    const p = fact.payload as unknown as Payload;
    // The provider's latest word wins: a payment confirmed and then reversed is not paid.
    const later = await this.db
      .select({ payload: connectionFacts.payload, fetchedAt: connectionFacts.fetchedAt, ref: connectionFacts.providerRef })
      .from(connectionFacts)
      .where(and(eq(connectionFacts.connectionId, fact.connectionId), eq(connectionFacts.scope, 'payment_confirmations')))
      .orderBy(asc(connectionFacts.fetchedAt), asc(connectionFacts.providerRef));
    const latest = later.filter((r) => (r.payload as unknown as Payload).paymentRef === p.paymentRef).pop();
    if (p.status !== 'confirmed' || (latest && (latest.payload as unknown as Payload).status !== 'confirmed')) throw notVerified((latest?.payload as unknown as Payload | undefined)?.status ?? p.status);
    const [already] = await this.db
      .select({ id: obligationInstances.id })
      .from(obligationInstances)
      .where(eq(obligationInstances.confirmationFactId, fact.id));
    if (already) throw new AppError(HttpStatus.CONFLICT, 'confirmation_already_recorded', 'This confirmation already paid a bill.');
    try {
      return await this.obligations.confirm(actor, spaceId, input.obligationId, input.scheduledOn, {
        factId: fact.id,
        paidOn: p.paidOn,
        amountMinor: String(p.amountMinor),
        paymentAccountId: input.paymentAccountId,
      });
    } catch (err) {
      const code = (err as { code?: string }).code ?? (err as { cause?: { code?: string } }).cause?.code;
      if (code === 'UF016') throw notVerified(p.status);
      if (isUniqueViolation(err)) throw new AppError(HttpStatus.CONFLICT, 'confirmation_already_recorded', 'This confirmation already paid a bill.');
      throw err;
    }
  }
}

function notVerified(status: string): AppError {
  return new AppError(HttpStatus.CONFLICT, 'confirmation_not_verified', 'The provider has not confirmed this payment, so it is not recorded as paid.', { status });
}
