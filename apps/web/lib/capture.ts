import type { LedgerAccount } from './ledger';
import type { SpendView } from './spending';

/** How many categories are one tap away; the rest are in a list. */
export const QUICK_CATEGORIES = 6;

/**
 * US-069 / FR-139: the categories this person actually uses, most used first (most recent breaks a
 * tie), then the rest in their usual order — so the common spend is one tap.
 */
export function rankCategories(categories: LedgerAccount[], recent: Pick<SpendView, 'lines' | 'createdAt'>[]): LedgerAccount[] {
  const uses = new Map<string, { n: number; last: string }>();
  for (const s of recent) {
    for (const l of s.lines) {
      const u = uses.get(l.categoryAccountId) ?? { n: 0, last: '' };
      uses.set(l.categoryAccountId, { n: u.n + 1, last: s.createdAt > u.last ? s.createdAt : u.last });
    }
  }
  const order = new Map(categories.map((c, i) => [c.id, i]));
  return [...categories].sort((a, b) => {
    const ua = uses.get(a.id);
    const ub = uses.get(b.id);
    if (ua && ub) return ub.n - ua.n || ub.last.localeCompare(ua.last);
    if (ua) return -1;
    if (ub) return 1;
    return order.get(a.id)! - order.get(b.id)!;
  });
}

/**
 * What the spend is paid with before anyone chooses: the account used last time on this device, if it
 * is still there; else the one used most recently; else cash, then a bank, then whatever there is.
 */
export function defaultPayer(payers: LedgerAccount[], remembered: string | null, recent: Pick<SpendView, 'paymentAccountId'>[]): string {
  const ids = new Set(payers.map((p) => p.id));
  if (remembered && ids.has(remembered)) return remembered;
  const last = recent.find((s) => ids.has(s.paymentAccountId));
  if (last) return last.paymentAccountId;
  return (payers.find((a) => a.moneyKind === 'cash') ?? payers.find((a) => a.moneyKind === 'bank') ?? payers[0])?.id ?? '';
}

/** Where this device remembers the last account paid with, per space. */
export const payerKey = (spaceId: string) => `ufe.capture.payer.${spaceId}`;
