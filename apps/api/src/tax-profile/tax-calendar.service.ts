import { Injectable, Inject, HttpStatus } from '@nestjs/common';
import {
  addDays,
  fiscalYearClosingIn,
  nonWorkingDay,
  type NonWorkingDay,
  OBLIGATION_ROW,
  obligationsFor,
  periodEnd,
  PREPARE_WORKING_DAYS,
  type RuleStanding,
  type SourceConfidence,
  statutoryDue,
  type TaxCategory,
  type TaxObligation,
} from '@ufe/shared';
import { and, desc, eq, lte } from 'drizzle-orm';
import { HolidaysService } from '../calendar/holidays.service';
import { Clock } from '../common/clock';
import { AppError } from '../common/errors';
import { Database, DB } from '../db/database';
import { employees, obligationCompletions, spaces, taxProfiles, type User } from '../db/schema';
import { isUniqueViolation } from '../ledger/ledger.service';
import { RulesService, type RuleSetView } from '../rules/rules.service';
import { SpacesService } from '../spaces/spaces.service';
import { TaxProfileService, type TaxReadiness } from './tax-profile.service';

type ProfileRow = typeof taxProfiles.$inferSelect;

/**
 * E17 / US-088: one obligation on the calendar. Its statutory date as the rule set gives it, the day it
 * actually falls due when that is not a working day, and — told apart — the day the product suggests
 * having it ready (FR-181). It cites the rule row, the set's version and its effective period (FR-179).
 */
export interface CalendarEntry {
  obligation: TaxObligation;
  /** What it covers: a month, a calendar year (IR-1) or a fiscal year (IR-2). */
  period: { kind: 'month' | 'year' | 'fiscal_year'; label: string; from: string; to: string };
  /** The date the rule gives. */
  statutoryOn: string;
  /** The date it is due: the statutory date, or the next working day after it. */
  dueOn: string;
  /** Why the statutory date moved, when it did. */
  moved: NonWorkingDay | null;
  /** The product's recommendation, not the law: a few working days before. */
  prepareBy: string;
  status: 'past' | 'upcoming';
  /** FR-188: the taxpayer's own report that it was done outside UFE; never UFE's claim that it was filed. */
  completion: CompletionView | null;
  /** FR-178: the profile in force for the period that made it apply. */
  profile: { id: string; category: TaxCategory; effectiveFrom: string };
  rule: {
    id: string;
    version: number;
    title: string;
    effectiveFrom: string;
    effectiveTo: string | null;
    standing: RuleStanding;
    signed: boolean;
    row: string;
    value: unknown;
    sources: { fact: string; authority: string; documentRef: string; url: string | null; confidence: SourceConfidence }[];
  };
}

export interface CompletionView {
  completedOn: string;
  note: string | null;
  reportedBy: 'user';
  reportedAt: string;
}

export interface CompletionInput {
  obligation: TaxObligation;
  period: string;
  completedOn: string;
  note?: string;
}

const PERIOD_SHAPE: Record<TaxObligation, RegExp> = {
  ir3: /^[0-9]{4}-(0[1-9]|1[0-2])$/,
  f606: /^[0-9]{4}-(0[1-9]|1[0-2])$/,
  f607: /^[0-9]{4}-(0[1-9]|1[0-2])$/,
  it1: /^[0-9]{4}-(0[1-9]|1[0-2])$/,
  ir1: /^[0-9]{4}$/,
  ir2: /^[0-9]{4}-[0-9]{2}-[0-9]{2}\/[0-9]{4}-[0-9]{2}-[0-9]{2}$/,
};

export interface TaxCalendar {
  year: number;
  readiness: TaxReadiness;
  /** Every obligation due in the year, by due date. */
  entries: CalendarEntry[];
  /** Periods with no confirmed profile in force: nothing is assumed for them (FR-176). */
  withoutProfile: string[];
  /** Periods whose profile carries obligations this calendar does not cover yet (the RST's). */
  notCovered: { period: string; category: TaxCategory }[];
  /** Periods no deadline rule set covers. */
  withoutRules: string[];
}

@Injectable()
export class TaxCalendarService {
  constructor(
    @Inject(DB) private readonly db: Database,
    private readonly clock: Clock,
    private readonly spaces: SpacesService,
    private readonly rules: RulesService,
    private readonly holidays: HolidaysService,
    private readonly taxProfiles: TaxProfileService,
  ) {}

  /** The obligations whose due date falls in `year`, each from the profile and the rule set of its period. */
  async calendar(userId: string, spaceId: string, year: number): Promise<TaxCalendar> {
    const space = await this.spaces.requirePermission(userId, spaceId, 'ledger.read');
    if (space.kind !== 'business') throw new AppError(HttpStatus.BAD_REQUEST, 'business_only', 'A tax calendar is for a business.');
    const [{ startMonth }] = (await this.db.select({ startMonth: spaces.fiscalYearStartMonth }).from(spaces).where(eq(spaces.id, spaceId))) as [{ startMonth: number }];
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(this.clock.now());
    const profiles = await this.db.select().from(taxProfiles).where(eq(taxProfiles.spaceId, spaceId)).orderBy(desc(taxProfiles.effectiveFrom));
    const staff = await this.db.select({ startedOn: employees.startedOn, endedOn: employees.endedOn }).from(employees).where(and(eq(employees.spaceId, spaceId), lte(employees.startedOn, `${year}-12-31`)));
    const sets = await this.rules.schedule('tax_deadlines');
    const days = await this.holidays.between(`${year - 1}-12-01`, `${year + 1}-01-31`);
    const readiness = (await this.taxProfiles.summary(userId, spaceId)).readiness;
    const reported = new Map((await this.db.select().from(obligationCompletions).where(eq(obligationCompletions.spaceId, spaceId))).map((c) => [`${c.obligation}|${c.period}`, c]));

    const inForce = (day: string): ProfileRow | undefined => profiles.find((p) => p.effectiveFrom <= day);
    const setFor = (day: string): RuleSetView | undefined => sets.find((s) => s.effectiveFrom <= day && (s.effectiveTo === null || day <= s.effectiveTo));
    const working = (day: string) => nonWorkingDay(day, days) === null;
    const prepareBy = (due: string) => {
      let d = due;
      for (let n = 0; n < PREPARE_WORKING_DAYS; ) {
        d = addDays(d, -1);
        if (working(d)) n++;
      }
      return d;
    };

    // Monthly periods December of last year to November: their returns fall due in this year.
    const periods: { kind: CalendarEntry['period']['kind']; label: string; from: string; to: string; annual: boolean }[] = [];
    for (let i = 0; i < 12; i++) {
      const y = i === 0 ? year - 1 : year;
      const m = i === 0 ? 12 : i;
      const label = `${y}-${String(m).padStart(2, '0')}`;
      periods.push({ kind: 'month', label, from: `${label}-01`, to: periodEnd(label), annual: false });
    }
    // Annual returns due this year: IR-1 for last calendar year; IR-2 for a fiscal year that closed in time.
    periods.push({ kind: 'year', label: String(year - 1), from: `${year - 1}-01-01`, to: `${year - 1}-12-31`, annual: true });
    for (const closing of [year - 1, year]) {
      const fy = fiscalYearClosingIn(closing, startMonth);
      periods.push({ kind: 'fiscal_year', label: `${fy.from}/${fy.to}`, from: fy.from, to: fy.to, annual: true });
    }

    const entries: CalendarEntry[] = [];
    const withoutProfile = new Set<string>();
    const notCovered: TaxCalendar['notCovered'] = [];
    const withoutRules = new Set<string>();
    for (const p of periods) {
      const profile = inForce(p.to);
      if (!profile) {
        withoutProfile.add(p.label);
        continue;
      }
      const hasEmployees = staff.some((e) => e.startedOn <= p.to && (e.endedOn === null || e.endedOn >= p.from));
      let due = obligationsFor({ category: profile.category, itbisRegistered: profile.itbisRegistered, hasEmployees }, p.annual ? 'annual' : 'monthly');
      if (p.kind === 'year') due = due.filter((o) => o === 'ir1');
      if (p.kind === 'fiscal_year') due = due.filter((o) => o === 'ir2');
      if (!p.annual && profile.category.endsWith('_rst')) notCovered.push({ period: p.label, category: profile.category });
      if (due.length === 0) continue;
      const set = setFor(p.to);
      if (!set) {
        withoutRules.add(p.label);
        continue;
      }
      for (const obligation of due) {
        const statutoryOn = statutoryDue(obligation, obligation === 'ir2' ? p.to : p.label, set.values);
        if (!statutoryOn) {
          withoutRules.add(p.label);
          continue;
        }
        const moved = set.values.nonWorkingDay === 'next_working_day' ? nonWorkingDay(statutoryOn, days) : null;
        const dueOn = moved?.nextWorkingDay ?? statutoryOn;
        if (!dueOn.startsWith(`${year}-`)) continue;
        const row = OBLIGATION_ROW[obligation];
        entries.push({
          obligation,
          period: { kind: p.kind, label: p.label, from: p.from, to: p.to },
          statutoryOn,
          dueOn,
          moved,
          prepareBy: prepareBy(dueOn),
          status: dueOn < today ? 'past' : 'upcoming',
          completion: completionView(reported.get(`${obligation}|${p.label}`)),
          profile: { id: profile.id, category: profile.category, effectiveFrom: profile.effectiveFrom },
          rule: {
            id: set.id,
            version: set.version,
            title: set.title,
            effectiveFrom: set.effectiveFrom,
            effectiveTo: set.effectiveTo,
            standing: set.standing,
            signed: set.reviewer !== null,
            row,
            value: set.values[row] ?? null,
            sources: set.sources
              .filter((x) => x.factKey === row || (moved !== null && x.factKey === 'nonWorkingDay'))
              .map((x) => ({ fact: x.fact, authority: x.authority, documentRef: x.documentRef, url: x.url ?? null, confidence: x.confidence })),
          },
        });
      }
    }
    entries.sort((a, b) => a.dueOn.localeCompare(b.dueOn) || a.obligation.localeCompare(b.obligation));
    return { year, readiness, entries, withoutProfile: [...withoutProfile], notCovered, withoutRules: [...withoutRules] };
  }

  /**
   * FR-188: the taxpayer marks an obligation done outside UFE. Recorded once, as their report; marking it
   * again returns the report already made.
   */
  async complete(actor: User, spaceId: string, input: CompletionInput): Promise<CompletionView> {
    const space = await this.spaces.requirePermission(actor.id, spaceId, 'ledger.post');
    if (space.kind !== 'business') throw new AppError(HttpStatus.BAD_REQUEST, 'business_only', 'A tax calendar is for a business.');
    if (!PERIOD_SHAPE[input.obligation].test(input.period)) {
      throw new AppError(HttpStatus.BAD_REQUEST, 'validation_failed', 'That period does not fit this obligation.', { obligation: input.obligation });
    }
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: space.timezone }).format(this.clock.now());
    if (input.completedOn > today) throw new AppError(HttpStatus.BAD_REQUEST, 'date_in_future', 'It is marked done once it is done.');
    const find = async () =>
      (await this.db.select().from(obligationCompletions).where(and(eq(obligationCompletions.spaceId, spaceId), eq(obligationCompletions.obligation, input.obligation), eq(obligationCompletions.period, input.period))))[0];
    const existing = await find();
    if (existing) return completionView(existing)!;
    try {
      const [row] = await this.db
        .insert(obligationCompletions)
        .values({ spaceId, obligation: input.obligation, period: input.period, completedOn: input.completedOn, note: input.note?.trim() || null, actorUserId: actor.id, createdAt: this.clock.now() })
        .returning();
      return completionView(row)!;
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      return completionView(await find())!;
    }
  }
}

function completionView(c: typeof obligationCompletions.$inferSelect | undefined): CompletionView | null {
  return c ? { completedOn: c.completedOn, note: c.note, reportedBy: 'user', reportedAt: c.createdAt.toISOString() } : null;
}
