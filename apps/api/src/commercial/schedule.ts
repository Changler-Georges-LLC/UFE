import type { Cadence } from '@ufe/shared';

/**
 * US-076: when a subscription is charged — on the days the money arrives. A fortnight follows one of two
 * calendars: the Dominican pay days (the 15th and the last day of the month) or the 1st and the 16th.
 * Other cadences charge on the same day of the month as they started. Dates are calendar days
 * ('YYYY-MM-DD'), worked out without clocks or time zones.
 */
export const ANCHORS = ['payday', 'start'] as const;
export type Anchor = (typeof ANCHORS)[number];

export interface ChargeSlot {
  dueOn: string;
  periodStart: string;
  /** The day the next period starts (exclusive end). */
  periodEnd: string;
  amountMinor: bigint;
  /** A first period shorter than a whole one is charged for its days only. */
  prorated: boolean;
}

const pad = (n: number) => String(n).padStart(2, '0');
const iso = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
const parts = (date: string) => date.split('-').map(Number) as [number, number, number];
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const days = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/** The fortnight anchor days of one month. */
function anchorsOf(y: number, m: number, anchor: Anchor): string[] {
  return anchor === 'payday' ? [iso(y, m, 15), iso(y, m, lastDay(y, m))] : [iso(y, m, 1), iso(y, m, 16)];
}

/** The anchor on or before `date`, and the one after it. */
function fortnightAround(date: string, anchor: Anchor): [string, string] {
  const [y, m] = parts(date);
  const prevMonth = m === 1 ? [y - 1, 12] : [y, m - 1];
  const nextMonth = m === 12 ? [y + 1, 1] : [y, m + 1];
  const all = [...anchorsOf(prevMonth[0]!, prevMonth[1]!, anchor), ...anchorsOf(y, m, anchor), ...anchorsOf(nextMonth[0]!, nextMonth[1]!, anchor)];
  const start = all.filter((a) => a <= date).at(-1)!;
  const end = all.find((a) => a > date)!;
  return [start, end];
}

/** The same day `months` later, held to the month's last day (31 Jan + 1 month = 28/29 Feb). */
function addMonths(date: string, months: number, dayOfMonth: number): string {
  const [y, m] = parts(date);
  const total = y * 12 + (m - 1) + months;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  return iso(ny, nm, Math.min(dayOfMonth, lastDay(ny, nm)));
}

const MONTHS: Record<Exclude<Cadence, 'quincenal'>, number> = { mensual: 1, trimestral: 3, semestral: 6, anual: 12 };

/** Rounded half up, never below one cent: an exact share of a whole period's price. */
export function prorate(price: bigint, partDays: number, wholeDays: number): bigint {
  const share = (price * BigInt(partDays) * 2n + BigInt(wholeDays)) / (BigInt(wholeDays) * 2n);
  return share < 1n ? 1n : share;
}

/**
 * The charges from `start` on, `count` of them. For a fortnight, a start between two anchors pays for
 * the days to the next anchor only, and every charge after falls on an anchor.
 */
export function schedule(cadence: Cadence, price: bigint, start: string, count: number, anchor: Anchor = 'payday'): ChargeSlot[] {
  const out: ChargeSlot[] = [];
  if (cadence === 'quincenal') {
    const [from, to] = fortnightAround(start, anchor);
    let periodStart = start;
    let periodEnd = to;
    const prorated = from !== start;
    out.push({ dueOn: start, periodStart, periodEnd, amountMinor: prorated ? prorate(price, days(start, to), days(from, to)) : price, prorated });
    while (out.length < count) {
      periodStart = periodEnd;
      periodEnd = fortnightAround(periodStart, anchor)[1];
      out.push({ dueOn: periodStart, periodStart, periodEnd, amountMinor: price, prorated: false });
    }
    return out;
  }
  const months = MONTHS[cadence];
  const day = parts(start)[2];
  for (let i = 0; i < count; i++) {
    const periodStart = i === 0 ? start : addMonths(start, months * i, day);
    out.push({ dueOn: periodStart, periodStart, periodEnd: addMonths(start, months * (i + 1), day), amountMinor: price, prorated: false });
  }
  return out;
}

/** The period that contains `date`, for a subscription that started on `start`. */
export function periodAt(cadence: Cadence, price: bigint, start: string, date: string, anchor: Anchor = 'payday'): ChargeSlot | null {
  if (date < start) return null;
  // Periods are at least ~14 days, so walking from the start reaches any date within a few years quickly.
  for (const slot of schedule(cadence, price, start, 400, anchor)) if (slot.periodStart <= date && date < slot.periodEnd) return slot;
  return null;
}
