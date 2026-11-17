/**
 * Dominican public holidays (días feriados). Ley 139-97 moves some of them to a Monday: one falling on
 * a Tuesday or Wednesday is observed the Monday before, on a Thursday or Friday the Monday after.
 * Some never move (Año Nuevo, Altagracia, Independencia, Viernes Santo, Corpus Christi, Restauración,
 * Las Mercedes, Navidad), and none that falls on a weekend does. The Ministerio de Trabajo publishes
 * each year's calendar; UFE keeps it as a table, with its source, rather than computing it.
 */
export const HOLIDAY_KEYS = [
  'new_year',
  'epiphany',
  'altagracia',
  'duarte',
  'independence',
  'good_friday',
  'labour_day',
  'corpus_christi',
  'restoration',
  'mercedes',
  'constitution',
  'christmas',
] as const;
export type HolidayKey = (typeof HOLIDAY_KEYS)[number];

export interface Holiday {
  /** The day it is observed — the one that is not worked. */
  observedOn: string;
  key: HolidayKey;
  /** The day it commemorates; different from `observedOn` when the law moved it. */
  originalOn: string;
}

export interface NonWorkingDay {
  reason: 'holiday' | 'saturday' | 'sunday';
  holiday: HolidayKey | null;
  /** The first day after it that is a weekday and not a holiday. */
  nextWorkingDay: string;
}

function weekday(iso: string): number {
  return new Date(`${iso}T00:00:00Z`).getUTCDay();
}

function plusDays(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Whether people work that day: a weekday that is not a holiday. */
export function isWorkingDay(iso: string, holidays: readonly Pick<Holiday, 'observedOn'>[]): boolean {
  const w = weekday(iso);
  return w !== 0 && w !== 6 && !holidays.some((h) => h.observedOn === iso);
}

export function nextWorkingDay(iso: string, holidays: readonly Pick<Holiday, 'observedOn'>[]): string {
  let d = plusDays(iso, 1);
  while (!isWorkingDay(d, holidays)) d = plusDays(d, 1);
  return d;
}

/** Why a day is not worked, and the next one that is; null for a working day. */
export function nonWorkingDay(iso: string, holidays: readonly Holiday[]): NonWorkingDay | null {
  if (isWorkingDay(iso, holidays)) return null;
  const holiday = holidays.find((h) => h.observedOn === iso);
  const w = weekday(iso);
  return { reason: holiday ? 'holiday' : w === 6 ? 'saturday' : 'sunday', holiday: holiday?.key ?? null, nextWorkingDay: nextWorkingDay(iso, holidays) };
}
