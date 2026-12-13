import { ACCOUNT_HOLDERS, SUSPENSION_REASONS, USER_REVOKE_REASONS } from '@ufe/shared';
import { CONNECTION_SCOPES, CONNECTION_STATUSES, DELIVERY_MODES, NOTIFICATION_CATEGORIES, categoriesFor } from '@ufe/shared';
import { CONSENT_ERRORS } from '@/lib/connections';
import { CADENCES, CAPABILITIES, CAPABILITY_KINDS, type Capability, DENOMINATIONS, DISCLOSURES, PAYMENT_METHODS, denominationTotal, LOCALES, NEVER_GATED, PLANS, RETAINED_AFTER_DELETION } from '@ufe/shared';
import { NAV } from '@/lib/nav';
import { CSV_ENTITIES as EXPORT_CSV_ENTITIES } from '@/lib/export';
import { PAGE_CAPABILITY, previewOn } from '@/lib/plans';
import { ANCHORS, CARD_ERRORS, CHECKOUT_ERRORS } from '@/lib/pricing';
import { GUIDANCE_AUDIENCES, GUIDANCE_CATEGORIES } from '@/lib/guidance';
import { NOTIFICATION_KINDS, safeHref } from '@/lib/notifications';
import { describe, expect, it } from 'vitest';
import { RESTORE_ERRORS } from '@/components/RestoreArchive';
import { AUDIT_FILTERS, AUDIT_OBJECTS, auditHref } from '@/lib/audit';
import { DELETION_ERRORS } from '@/lib/deletion';
import { defaultPayer, QUICK_CATEGORIES, rankCategories } from '@/lib/capture';
import { desktop, filenameOf, forgetDevice, installFilePicker, saveFile } from '@/lib/native';
import { parseError, postJson, sendJson } from '@/lib/api';
import { resetOutcome, retryMinutes, signInProblem } from '@/lib/auth-errors';
import { format, MESSAGES, resolveLocale } from '@/lib/i18n';
import { isValidEmail, isValidPassword, isValidSpaceName } from '@/lib/validation';
import { verifyOutcome } from '@/lib/verify-outcome';
import { safeNext } from '@/lib/redirect';
import { byDirection } from '@/lib/informal';
import { ADJUSTMENT_REASONS, ITEM_KINDS, REASONS_THAT_ADD } from '@/lib/inventory';
import { PETTY_CASH_MOVEMENT_KINDS } from '@/lib/petty-cash';
import { TILL_STATUSES } from '@/lib/till';
import { ATTACHMENT_TARGETS, sizeText, targetHref } from '@/lib/documents';
import { MAPPED_COLUMNS, ROW_REASONS, ROW_STATUSES } from '@/lib/notebook';
import { neighbours, ONBOARDING_PATHS, ONBOARDING_STEPS } from '@/lib/onboarding';
import { BLOCKER_KINDS, CARRY_GROUPS, CHANGE_KINDS, CLOSE_CHECKS, COMPARISON_ABSENCES, MONTH_STATES, previousMonth } from '@/lib/periods';
import { RECONCILIATION_STATES, UNREADABLE_REASONS, VARIANCE_REASONS } from '@/lib/reconciliation';
import { formatTaxId, nonWorkingDay, taxIdCheckDigitOk } from '@ufe/shared';
import { AGEING_BUCKETS, ageingDate, cleanTaxId, lineAmount, parseQuantity, quantityText, CONTROLS, WRITE_OFF_REASONS } from '@/lib/sales';
import { householdMoney, ownSharedMoney } from '@/lib/household';
import { freeCategories, RELATIONSHIPS } from '@/lib/dependents';
import { ASSET_CATEGORIES, asOfFromParam, parseValuationToMinor, VALUATION_BASES } from '@/lib/assets';
import { ACTIONS, emergencyTarget, type GoalView, linkableAccounts, openEmergencyFund } from '@/lib/goals';
import { percentToBps, principalShare, savingsVsMinimums } from '@/lib/debts';
import { bpsToPercentText, comingDue, countryName, instancePath, percentTextToBps, RECORDABLE_KINDS } from '@/lib/obligations';
import { categoryGroups } from '@/lib/ledger';
import { monthFromParam, shiftMonth, usedPercent } from '@/lib/budgets';
import { allocate, payFromAccounts, receiptProblem, refundable, spendCategories } from '@/lib/spending';
import { horizonFromParam, statedExclusions } from '@/lib/available';
import {
  barScale,
  depositAccounts,
  includeOneOffFromParam,
  incomeCategories,
  payslipNet,
  settlePath,
  tabFromParam,
  yearFromParam,
} from '@/lib/income';
import { formatMinor, minorToInput, parseAmountToMinor } from '@/lib/money';
import { accountName, canBeReversed, checkBalance, describeMovement, entryTotalMinor, CASH_COUNT_REASONS, cashVariance, MONEY_KINDS, movementLines, transferAccounts } from '@/lib/ledger';

function keys(value: unknown, prefix = ''): string[] {
  if (typeof value !== 'object' || value === null) return [prefix];
  return Object.entries(value).flatMap(([k, v]) => keys(v, prefix ? `${prefix}.${k}` : k));
}

function leaves(value: unknown): unknown[] {
  if (typeof value !== 'object' || value === null) return [value];
  return Object.values(value).flatMap(leaves);
}

describe('text files', () => {
  const spanish = keys(MESSAGES.es).sort();

  it.each(LOCALES)('%s has exactly the Spanish keys', (locale) => {
    expect(keys(MESSAGES[locale]).sort()).toEqual(spanish);
  });

  it.each(LOCALES)('%s has no empty strings', (locale) => {
    for (const text of leaves(MESSAGES[locale])) {
      expect(typeof text === 'string' && text.trim().length > 0).toBe(true);
    }
  });

  it('defaults to Spanish for a missing or unknown language', () => {
    expect(resolveLocale(undefined)).toBe('es');
    expect(resolveLocale('de')).toBe('es');
    expect(resolveLocale('fr')).toBe('fr');
  });

  it('fills placeholders', () => {
    expect(format('Hola {email}', { email: 'a@b.do' })).toBe('Hola a@b.do');
  });
});

describe('client validation mirrors the API', () => {
  it.each([
    ['maria@example.com', true],
    ['  maria@example.com ', true],
    ['maria@', false],
    ['no-at-sign.com', false],
  ])('email %s -> %s', (email, ok) => {
    expect(isValidEmail(email)).toBe(ok);
  });

  it.each([
    ['clave-segura-2026', true],
    ['corta', false],
    [' '.repeat(12), false],
    ['x'.repeat(129), false],
  ])('password %s -> %s', (password, ok) => {
    expect(isValidPassword(password)).toBe(ok);
  });
});

describe('API client', () => {
  const respond = (status: number, body: unknown): typeof fetch =>
    (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;

  it('returns data on success', async () => {
    const result = await postJson('/v1/x', {}, respond(202, { status: 'verification_pending' }));
    expect(result).toEqual({ ok: true, status: 202, data: { status: 'verification_pending' } });
  });

  it('returns the typed error on failure', async () => {
    const body = { error: { code: 'verification_token_expired', message: 'expired' } };
    const result = await postJson('/v1/x', {}, respond(410, body));
    expect(result).toEqual({ ok: false, status: 410, error: body.error });
  });

  it('reports a network failure as its own code', async () => {
    const failing = (async () => {
      throw new TypeError('offline');
    }) as typeof fetch;
    const result = await postJson('/v1/x', {}, failing);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error.code).toBe('network_error');
  });

  it('does not trust a malformed error body', () => {
    expect(parseError({ nope: true }).code).toBe('unexpected_response');
  });
});

describe('verification page outcome', () => {
  it.each([
    [{ ok: true as const, status: 200, data: { status: 'verified' } }, 'verified'],
    [{ ok: true as const, status: 200, data: { status: 'already_verified' } }, 'already'],
    [{ ok: false as const, status: 410, error: { code: 'verification_token_expired', message: '' } }, 'expired'],
    [{ ok: false as const, status: 400, error: { code: 'verification_token_invalid', message: '' } }, 'invalid'],
    [{ ok: false as const, status: 0, error: { code: 'network_error', message: '' } }, 'error'],
  ])('maps %o to %s', (result, expected) => {
    expect(verifyOutcome(result)).toBe(expected);
  });
});

describe('sign-in errors', () => {
  const err = (code: string, details?: unknown) => ({ code, message: '', details });

  it.each([
    ['invalid_credentials', { kind: 'invalid' }],
    ['email_not_verified', { kind: 'not_verified' }],
    ['internal_error', { kind: 'generic' }],
  ])('%s -> %o', (code, expected) => {
    expect(signInProblem(err(code))).toEqual(expected);
  });

  it('turns the retry delay into whole minutes', () => {
    expect(signInProblem(err('rate_limited', { retryAfterSeconds: 900 }))).toEqual({ kind: 'rate_limited', minutes: 15 });
    expect(retryMinutes(err('rate_limited', { retryAfterSeconds: 61 }))).toBe(2);
    expect(retryMinutes(err('rate_limited'), 60)).toBe(60);
  });

  it.each([
    [null, 'done'],
    [err('reset_token_expired'), 'expired'],
    [err('reset_token_invalid'), 'invalid'],
    [err('network_error'), 'error'],
  ])('reset %o -> %s', (error, expected) => {
    expect(resetOutcome(error)).toBe(expected);
  });
});

describe('household name', () => {
  it.each([
    ['Casa Peralta', true],
    ['  Casa  ', true],
    ['   ', false],
    ['', false],
    ['x'.repeat(80), true],
    ['x'.repeat(81), false],
  ])('%j -> %s', (name, ok) => {
    expect(isValidSpaceName(name)).toBe(ok);
  });
});

describe('API client methods', () => {
  it('sends PUT with a JSON body', async () => {
    let seen: { method?: string; body?: unknown } = {};
    const capture = (async (_url: string, init?: RequestInit) => {
      seen = { method: init?.method, body: init?.body };
      return new Response(JSON.stringify({ activeSpaceId: 'x' }), { status: 200 });
    }) as typeof fetch;
    const result = await sendJson('PUT', '/v1/auth/session/space', { spaceId: 'x' }, capture);
    expect(seen).toEqual({ method: 'PUT', body: JSON.stringify({ spaceId: 'x' }) });
    expect(result).toEqual({ ok: true, status: 200, data: { activeSpaceId: 'x' } });
  });
});

describe('where to go after signing in', () => {
  it.each([
    ['/invitacion?token=abc', '/invitacion?token=abc'],
    ['/inicio', '/inicio'],
    [undefined, '/inicio'],
    [['/a', '/b'], '/inicio'],
    ['https://evil.example', '/inicio'],
    ['//evil.example', '/inicio'],
    ['/\\evil.example', '/inicio'],
    ['javascript:alert(1)', '/inicio'],
    // Browsers strip tabs and line breaks, and read "\" as "/": each of these would become //evil.example.
    ['/\t/evil.example', '/inicio'],
    ['/\n/evil.example', '/inicio'],
    ['/\r/evil.example', '/inicio'],
    ['/%09/evil.example', '/%09/evil.example'],
    ['/inicio\\..\\..\\/evil.example', '/inicio'],
    ['/ventas?mes=2026-12#total', '/ventas?mes=2026-12#total'],
  ])('%j -> %s', (value, expected) => {
    expect(safeNext(value)).toBe(expected);
  });
});

describe('money (INV-13: no floating point)', () => {
  it.each([
    ['1250', 'es', '125000'],
    ['1,250.50', 'es', '125050'],
    ['RD$ 1,250.5', 'es', '125050'],
    ['0.01', 'en', '1'],
    ['.75', 'es', '75'],
    ['1 250,50', 'fr', '125050'],
    ['1.250,50', 'fr', '125050'],
    ['90071992547409.93', 'es', '9007199254740993'],
  ] as const)('%j in %s -> %s', (input, locale, minor) => {
    expect(parseAmountToMinor(input, locale)).toBe(minor);
  });

  it.each([
    ['', 'es'],
    ['0', 'es'],
    ['-5', 'es'],
    ['1.234', 'es'],
    ['12.5.0', 'es'],
    ['abc', 'es'],
    ['1e3', 'es'],
    ['99999999999999999', 'es'],
  ] as const)('refuses %j in %s', (input, locale) => {
    expect(parseAmountToMinor(input, locale)).toBeNull();
  });

  // Intl separates the currency with a no-break space; compare with plain spaces.
  const fmt = (minor: string) => formatMinor(minor, 'DOP', 'en').replace(/\u00a0/g, ' ');

  it('formats minor units without losing a cent', () => {
    expect(fmt('125050')).toBe('DOP 1,250.50');
    expect(fmt('-125050')).toBe('-DOP 1,250.50');
    expect(fmt('5')).toBe('DOP 0.05');
    expect(fmt('9007199254740993')).toBe('DOP 90,071,992,547,409.93');
  });

  it('round-trips what a person types', () => {
    expect(parseAmountToMinor(fmt('125050').replace('DOP', ''), 'en')).toBe('125050');
  });
});

describe('a movement as double entry', () => {
  it('lands as a debit where it arrives and a credit where it left', () => {
    expect(movementLines('cash', 'food', '125050')).toEqual([
      { accountId: 'food', direction: 'debit', amountMinor: '125050' },
      { accountId: 'cash', direction: 'credit', amountMinor: '125050' },
    ]);
  });

  it('reads a two-line entry back as from → to, and totals any entry', () => {
    const entry = { id: 'e', date: '2026-11-14', description: 'x', currency: 'DOP', lines: movementLines('cash', 'food', '500').map((l, i) => ({ ...l, lineNo: i + 1 })) };
    expect(describeMovement(entry)).toEqual({ fromId: 'cash', toId: 'food', amountMinor: '500' });
    expect(entryTotalMinor(entry)).toBe('500');
  });

  it('names template accounts in the reader’s language and keeps custom names', () => {
    expect(accountName({ name: null, templateKey: 'food', code: '5100' }, MESSAGES.es.accountNames)).toBe('Comida');
    expect(accountName({ name: null, templateKey: 'food', code: '5100' }, MESSAGES.fr.accountNames)).toBe('Alimentation');
    expect(accountName({ name: 'Colmado de Juan', templateKey: 'food', code: '5100' }, MESSAGES.es.accountNames)).toBe('Colmado de Juan');
  });
});

describe('US-010 live balance check', () => {
  const line = (direction: 'debit' | 'credit', amountMinor: string | null) => ({ accountId: 'a', direction, amountMinor });

  it('balances when what comes in equals what goes out', () => {
    expect(checkBalance([line('debit', '324000'), line('debit', '162000'), line('credit', '486000')])).toEqual({
      debitsMinor: '486000',
      creditsMinor: '486000',
      differenceMinor: '0',
      balanced: true,
    });
  });

  it('reports the difference, either way', () => {
    expect(checkBalance([line('debit', '125000'), line('credit', '120000')]).differenceMinor).toBe('5000');
    expect(checkBalance([line('debit', '1'), line('credit', '2')])).toMatchObject({ differenceMinor: '-1', balanced: false });
  });

  it('an empty entry is not balanced, and unfinished amounts count as nothing', () => {
    expect(checkBalance([line('debit', null), line('credit', null)]).balanced).toBe(false);
    expect(checkBalance([line('debit', '100'), line('credit', null)])).toMatchObject({ differenceMinor: '100', balanced: false });
  });

  it('stays exact past a JavaScript number', () => {
    const big = '9007199254740993';
    expect(checkBalance([line('debit', big), line('credit', big)]).balanced).toBe(true);
    expect(checkBalance([line('debit', big), line('credit', '9007199254740992')]).differenceMinor).toBe('1');
  });
});

describe('US-011 which entries can be reversed', () => {
  it('an ordinary entry can; a reversal or an already-reversed entry cannot', () => {
    expect(canBeReversed({ reversesEntryId: null, reversedByEntryId: null })).toBe(true);
    expect(canBeReversed({ reversesEntryId: 'x', reversedByEntryId: null })).toBe(false);
    expect(canBeReversed({ reversesEntryId: null, reversedByEntryId: 'y' })).toBe(false);
  });

  it('every reason has words in every language', () => {
    for (const locale of ['es', 'en', 'fr'] as const) {
      expect(Object.keys(MESSAGES[locale].ledger.reversal.reasons).sort()).toEqual(
        ['duplicate', 'not_mine', 'other', 'wrong_account', 'wrong_amount', 'wrong_date'],
      );
    }
  });
});

describe('US-013 account kinds', () => {
  it('every kind has a name and a plain explanation in every language', () => {
    for (const locale of ['es', 'en', 'fr'] as const) {
      const m = MESSAGES[locale].moneyAccounts;
      for (const kind of MONEY_KINDS) {
        expect(m.kinds[kind].length, `${locale}.${kind}`).toBeGreaterThan(0);
        expect(m.kindHelp[kind].length, `${locale}.${kind}`).toBeGreaterThan(0);
      }
    }
  });
});

describe('US-014 which accounts can take part in a transfer', () => {
  const acc = (id: string, extra: Record<string, unknown>) => ({
    id,
    parentId: null,
    code: '1',
    type: 'asset' as const,
    templateKey: null,
    name: id,
    isGroup: false,
    archived: false,
    balanceMinor: '0',
    moneyKind: null,
    ...extra,
  });

  it('only live money accounts: no categories, groups or archived accounts', () => {
    const list = [
      acc('bank', { moneyKind: 'bank' }),
      acc('card', { moneyKind: 'credit_card', type: 'liability' }),
      acc('food', { type: 'expense' }),
      acc('group', { isGroup: true }),
      acc('old', { moneyKind: 'cash', archived: true }),
    ];
    expect(transferAccounts(list).map((a) => a.id)).toEqual(['bank', 'card']);
  });
});

describe('US-015 cash count', () => {
  it('the difference is counted minus expected, exactly', () => {
    expect(cashVariance('670000', '645000')).toBe('-25000');
    expect(cashVariance('100000', '102000')).toBe('2000');
    expect(cashVariance('5000', '5000')).toBe('0');
    expect(cashVariance('5000', null)).toBeNull();
    expect(cashVariance('9007199254740993', '9007199254740992')).toBe('-1');
  });

  it('every reason, and the over/short account, has words in every language', () => {
    for (const locale of ['es', 'en', 'fr'] as const) {
      for (const r of CASH_COUNT_REASONS) expect(MESSAGES[locale].cashCount.reasons[r].length).toBeGreaterThan(0);
      expect(MESSAGES[locale].accountNames.cash_over_short.length).toBeGreaterThan(0);
    }
  });
});

describe('US-016 available money on the page', () => {
  it('reads the horizon from the Spanish URL, defaulting to this month', () => {
    expect(horizonFromParam('ahora')).toBe('now');
    expect(horizonFromParam('todo')).toBe('all');
    expect(horizonFromParam(undefined)).toBe('month');
    expect(horizonFromParam('mañana')).toBe('month');
  });

  it('states the exclusions that hold money, and always expected income', () => {
    const money = {
      excluded: [
        { key: 'savings' as const, amountMinor: '800000', accounts: [] },
        { key: 'credit_cards' as const, amountMinor: '0', accounts: [] },
        { key: 'archived' as const, amountMinor: '0', accounts: [] },
        { key: 'expected_income' as const, amountMinor: '0', accounts: [] },
      ],
    };
    expect(statedExclusions(money as never)).toEqual(['savings', 'expected_income']);
  });
});

describe('US-017 the payslip on the page', () => {
  it('AC-04.1: works out net from gross and the deductions, as the API will', () => {
    expect(payslipNet('8500000', ['258400', '243950', '97650'])).toEqual({ deductionsMinor: '600000', netMinor: '7900000' });
    expect(payslipNet('8500000', [])).toEqual({ deductionsMinor: '0', netMinor: '8500000' });
  });

  it('counts unfinished deductions as zero, and gives no net until there is a gross', () => {
    expect(payslipNet('100000', [null, '2500'])).toEqual({ deductionsMinor: '2500', netMinor: '97500' });
    expect(payslipNet(null, ['2500'])).toEqual({ deductionsMinor: '2500', netMinor: null });
    expect(payslipNet('1000', ['1500']).netMinor).toBe('-500');
  });

  it('offers money accounts for the net, never a card, a group or an archived one', () => {
    const base = { parentId: null, code: '', type: 'asset' as const, templateKey: null, name: 'x', isGroup: false, archived: false, balanceMinor: '0' };
    const list = [
      { ...base, id: 'bank', moneyKind: 'bank' as const },
      { ...base, id: 'card', moneyKind: 'credit_card' as const, type: 'liability' as const },
      { ...base, id: 'old', moneyKind: 'cash' as const, archived: true },
      { ...base, id: 'food', moneyKind: null, type: 'expense' as const },
      { ...base, id: 'savings', moneyKind: 'savings' as const },
    ];
    expect(depositAccounts(list).map((a) => a.id)).toEqual(['bank', 'savings']);
  });

  it('reads the year from the URL, never a future or nonsense one', () => {
    expect(yearFromParam('2025', 2026)).toBe(2025);
    expect(yearFromParam('2031', 2026)).toBe(2026);
    expect(yearFromParam('dos mil', 2026)).toBe(2026);
    expect(yearFromParam(undefined, 2026)).toBe(2026);
  });
});

describe('US-018 income months on the page', () => {
  const month = (m: string, regular: string, oneOff = '0') => ({ month: m, recurringMinor: regular, nonRecurringMinor: oneOff, inProgress: false });

  it('scales bars to the tallest month or the typical line, whichever is higher', () => {
    const { bars, typical } = barScale([month('2026-09', '4000000'), month('2026-10', '4500000', '20000000'), month('2026-11', '0')], '4500000');
    expect(bars[1]).toEqual({ regular: 18.36, oneOff: 81.63 });
    expect(bars[2]).toEqual({ regular: 0, oneOff: 0 });
    expect(typical).toBe(18.36);
    expect(barScale([month('2026-11', '1000')], '4000').typical).toBe(100);
  });

  it('draws nothing tall when there is no income at all', () => {
    expect(barScale([month('2026-11', '0')], null)).toEqual({ bars: [{ regular: 0, oneOff: 0 }], typical: null });
  });

  it('reads the tab and the one-off switch from the URL', () => {
    expect(tabFromParam('otro')).toBe('other');
    expect(tabFromParam(undefined)).toBe('payslip');
    expect(includeOneOffFromParam('1')).toBe(true);
    expect(includeOneOffFromParam('true')).toBe(false);
  });

  it('offers only postable income accounts as the kind of income', () => {
    const base = { parentId: null, code: '', templateKey: null, name: 'x', isGroup: false, archived: false, balanceMinor: '0', moneyKind: null };
    const list = [
      { ...base, id: 'freelance', type: 'income' as const },
      { ...base, id: 'group', type: 'income' as const, isGroup: true },
      { ...base, id: 'old', type: 'income' as const, archived: true },
      { ...base, id: 'food', type: 'expense' as const },
    ];
    expect(incomeCategories(list).map((a) => a.id)).toEqual(['freelance']);
  });
});

describe('US-019 expected income on the page', () => {
  it('opens the expected tab from the URL', () => {
    expect(tabFromParam('esperado')).toBe('expected');
    expect(tabFromParam('otro')).toBe('other');
    expect(tabFromParam('x')).toBe('payslip');
  });

  it('settles a one-off by its id and a rule instance by rule and date', () => {
    expect(settlePath('s1', { expectedId: 'e1', ruleId: null, dueOn: '2026-11-25' }, 'receive')).toBe(
      '/v1/spaces/s1/expected-income/e1/receive',
    );
    expect(settlePath('s1', { expectedId: null, ruleId: 'r1', dueOn: '2026-11-10' }, 'skip')).toBe(
      '/v1/spaces/s1/income-rules/r1/instances/2026-11-10/skip',
    );
  });
});

describe('US-020 spending on the page', () => {
  it('previews a split exactly as the API will save it (AC-04.3)', () => {
    expect(allocate(100000n, [1n, 1n, 1n])).toEqual([33334n, 33333n, 33333n]);
    expect(allocate(250000n, [70n, 30n])).toEqual([175000n, 75000n]);
    expect(allocate(100n, [1n, 0n])).toEqual([0n, 0n]);
  });

  it('checks a receipt before sending it', () => {
    expect(receiptProblem({ type: 'image/jpeg', size: 1000 })).toBeNull();
    expect(receiptProblem({ type: 'application/pdf', size: 4 * 1024 * 1024 })).toBeNull();
    expect(receiptProblem({ type: 'image/gif', size: 10 })).toBe('type');
    expect(receiptProblem({ type: 'image/png', size: 4 * 1024 * 1024 + 1 })).toBe('size');
  });

  it('pays with any money account, a card included; categorises with expense accounts you buy things in', () => {
    const base = { parentId: null, code: '', templateKey: null, name: 'x', isGroup: false, archived: false, balanceMinor: '0' };
    const list = [
      { ...base, id: 'bank', type: 'asset' as const, moneyKind: 'bank' as const },
      { ...base, id: 'card', type: 'liability' as const, moneyKind: 'credit_card' as const },
      { ...base, id: 'old', type: 'asset' as const, moneyKind: 'cash' as const, archived: true },
      { ...base, id: 'food', type: 'expense' as const, moneyKind: null },
      { ...base, id: 'group', type: 'expense' as const, moneyKind: null, isGroup: true },
      { ...base, id: 'salary', type: 'income' as const, moneyKind: null },
      { ...base, id: 'isr', type: 'expense' as const, moneyKind: null, templateKey: 'income_tax' },
      { ...base, id: 'overshort', type: 'expense' as const, moneyKind: null, templateKey: 'cash_over_short' },
    ];
    expect(payFromAccounts(list).map((a) => a.id)).toEqual(['bank', 'card']);
    expect(spendCategories(list).map((a) => a.id)).toEqual(['food']);
  });
});

describe('US-021 refunds on the page', () => {
  it('offers to refund what is left of a purchase, never more', () => {
    expect(refundable({ totalMinor: '150000', refundedMinor: '0' })).toBe(150000n);
    expect(refundable({ totalMinor: '150000', refundedMinor: '50000' })).toBe(100000n);
    expect(refundable({ totalMinor: '150000', refundedMinor: '150000' })).toBe(0n);
  });
});

describe('US-022 budgets on the page', () => {
  it('reads the month from the URL and steps across years', () => {
    expect(monthFromParam('2026-10', '2026-11')).toBe('2026-10');
    expect(monthFromParam('2026-13', '2026-11')).toBe('2026-11');
    expect(monthFromParam(undefined, '2026-11')).toBe('2026-11');
    expect(shiftMonth('2026-01', -1)).toBe('2025-12');
    expect(shiftMonth('2026-12', 1)).toBe('2027-01');
  });

  it('fills the bar by what was spent, full when over', () => {
    expect(usedPercent('350000', '1000000')).toBe(35);
    expect(usedPercent('0', '1000000')).toBe(0);
    expect(usedPercent('130000', '100000')).toBe(100);
    expect(usedPercent('5000', '0')).toBe(100);
    expect(usedPercent('-500', '1000')).toBe(0);
  });
});

describe('DEV-027 categories on the page', () => {
  it('groups live categories by kind and puts archived ones apart; money accounts and groups are not categories', () => {
    const base = { parentId: null, code: '', templateKey: null, name: 'x', isGroup: false, archived: false, balanceMinor: '0', moneyKind: null };
    const groups = categoryGroups([
      { ...base, id: 'food', type: 'expense' as const },
      { ...base, id: 'salary', type: 'income' as const },
      { ...base, id: 'old', type: 'expense' as const, archived: true, mergedIntoId: 'food' },
      { ...base, id: 'bank', type: 'asset' as const, moneyKind: 'bank' as const },
      { ...base, id: 'group', type: 'expense' as const, isGroup: true },
    ]);
    expect(groups.expense.map((a) => a.id)).toEqual(['food']);
    expect(groups.income.map((a) => a.id)).toEqual(['salary']);
    expect(groups.archived.map((a) => a.id)).toEqual(['old']);
  });
});

describe('US-023 obligations on the page', () => {
  it('names an instance by its scheduled date, even when it was moved', () => {
    const i = { obligationId: 'o1', scheduledOn: '2026-11-15' };
    expect(instancePath('s1', i, 'pay')).toBe('/v1/spaces/s1/obligations/o1/instances/2026-11-15/pay');
    expect(instancePath('s1', i)).toBe('/v1/spaces/s1/obligations/o1/instances/2026-11-15');
  });
});

describe('US-024 debts on the page', () => {
  it('reads a rate as people write it, exact to the hundredth', () => {
    expect(percentToBps('18.5')).toBe(1850);
    expect(percentToBps('18,5')).toBe(1850);
    expect(percentToBps('18')).toBe(1800);
    expect(percentToBps('0')).toBe(0);
    expect(percentToBps('12.75')).toBe(1275);
    expect(percentToBps('12.755')).toBeNull();
    expect(percentToBps('dieciocho')).toBeNull();
    expect(percentToBps('')).toBeNull();
  });

  it('shows how much of what was paid lowered the debt', () => {
    expect(principalShare({ principalMinor: '400000', interestMinor: '800000', feeMinor: '0', count: 1 })).toBe(33.3);
    expect(principalShare({ principalMinor: '0', interestMinor: '0', feeMinor: '0', count: 0 })).toBe(0);
  });
});

describe('US-025 the payoff plan on the page', () => {
  const r = (strategy: 'highest_rate_first' | 'lowest_balance_first' | 'fixed_payment', interest: string, paysOff = true) => ({
    strategy,
    paysOff,
    months: 10,
    endsOn: '2027-08',
    monthlyMinor: '0',
    totalPaidMinor: '0',
    totalInterestMinor: interest,
    payoffOrder: [],
    neverPaid: [],
  });

  it('states what the cheapest plan saves against paying just the payments', () => {
    const strategies = [r('highest_rate_first', '300000'), r('lowest_balance_first', '320000'), r('fixed_payment', '900000')];
    expect(savingsVsMinimums({ strategies, cheapest: 'highest_rate_first' })).toBe(600000n);
    expect(savingsVsMinimums({ strategies, cheapest: null })).toBeNull();
    // When paying just the payments never ends, there is no honest figure to compare with.
    expect(savingsVsMinimums({ strategies: [r('highest_rate_first', '300000'), r('fixed_payment', '0', false)], cheapest: 'highest_rate_first' })).toBeNull();
  });
});

describe('US-026 money between people on the page', () => {
  it('lists what I owe and what I am owed apart, settled ones last', () => {
    const a = (id: string, direction: 'i_owe' | 'owed_to_me', promisedOn: string, state: 'open' | 'overdue' | 'settled') => ({
      id,
      direction,
      counterparty: id,
      accountId: id,
      amountMinor: '1',
      outstandingMinor: '1',
      startedOn: '2026-01-01',
      promisedOn,
      promiseChanges: 0,
      state,
      note: null,
      settlements: [],
      createdAt: '',
    });
    const { iOwe, owedToMe } = byDirection([
      a('ana', 'i_owe', '2026-12-01', 'settled'),
      a('luis', 'i_owe', '2026-12-20', 'open'),
      a('pedro', 'owed_to_me', '2026-11-25', 'overdue'),
    ]);
    expect(iOwe.map((x) => x.id)).toEqual(['luis', 'ana']);
    expect(owedToMe.map((x) => x.id)).toEqual(['pedro']);
  });
});

describe('US-027 what comes due, on the home page', () => {
  const instance = (payee: string, dueOn: string) => ({
    obligationId: payee,
    kind: 'recurring_bill' as const,
    payee,
    categoryAccountId: 'c',
    scheduledOn: dueOn,
    dueOn,
    amountMinor: '100',
    amended: false,
    state: 'upcoming' as const,
    provenance: null,
    confirmationFactId: null,
    paidOn: null,
    spendId: null,
    skipReason: null,
    note: null,
    settledAt: null,
  });

  it('joins bills and money owed to people within the week, in date order, and counts what lapsed', () => {
    const outlook = { dueSoon: [instance('Edesur', '2026-11-15'), instance('Lejano', '2026-12-01')], lapsed: [instance('Agua', '2026-11-10')] };
    const people = [
      { id: 'a1', counterparty: 'Ana', promisedOn: '2026-11-14', outstandingMinor: '500', state: 'open', direction: 'i_owe' },
      { id: 'a2', counterparty: 'Pedro', promisedOn: '2026-11-15', outstandingMinor: '700', state: 'open', direction: 'owed_to_me' },
      { id: 'a3', counterparty: 'Luis', promisedOn: '2026-11-01', outstandingMinor: '900', state: 'overdue', direction: 'i_owe' },
    ];
    const { items, lapsedCount } = comingDue(outlook, people, '2026-11-14', '2026-11-21');
    expect(items.map((i) => [i.label, i.dueOn, i.person])).toEqual([
      ['Ana', '2026-11-14', 'Ana'],
      ['Edesur', '2026-11-15', null],
    ]);
    expect(lapsedCount).toBe(2);
  });
});

describe('US-028 goals on the page', () => {
  it('ties a goal only to an account where money is kept — never a card, never an archived one', () => {
    const base = { parentId: null, code: '', templateKey: null, name: 'x', isGroup: false, archived: false, balanceMinor: '0' };
    const list = [
      { ...base, id: 'savings', type: 'asset' as const, moneyKind: 'savings' as const },
      { ...base, id: 'card', type: 'liability' as const, moneyKind: 'credit_card' as const },
      { ...base, id: 'old', type: 'asset' as const, moneyKind: 'bank' as const, archived: true },
      { ...base, id: 'food', type: 'expense' as const, moneyKind: null },
    ];
    expect(linkableAccounts(list).map((a) => a.id)).toEqual(['savings']);
  });

  it('offers only the moves the API allows from each status; a closed goal can only be reopened', () => {
    expect(ACTIONS.active).toEqual(['pause', 'achieve', 'abandon']);
    expect(ACTIONS.paused).toEqual(['resume', 'achieve', 'abandon']);
    expect(ACTIONS.achieved).toEqual(['reopen']);
    expect(ACTIONS.abandoned).toEqual(['reopen']);
  });

  it('has a word for every history event and every status, in every language', () => {
    for (const locale of LOCALES) {
      const g = MESSAGES[locale].goals;
      expect(Object.keys(g.events).sort()).toEqual(['abandoned', 'achieved', 'created', 'edited', 'paused', 'reopened', 'resumed']);
      expect(Object.keys(g.states).sort()).toEqual(['abandoned', 'achieved', 'active', 'paused']);
      // US-029: the set-aside line names both the amount and the number of months.
      expect(g.progress.setAside).toContain('{amount}');
      expect(g.progress.setAside).toContain('{count}');
      expect(g.progress.saved).toContain('{saved}');
    }
  });
});

describe('US-030 the emergency fund on the page', () => {
  it('AC-06.2: RD$40,000 a month for 3 months is RD$120,000, the same sum the API makes', () => {
    expect(emergencyTarget(3, '4000000')).toBe('12000000');
    expect(emergencyTarget(6, '4000000')).toBe('24000000');
  });

  it('knows when an emergency fund is already open, so a second is not offered', () => {
    const goal = (kind: GoalView['kind'], status: GoalView['status']) => ({ kind, status }) as GoalView;
    expect(openEmergencyFund([goal('custom', 'active')])).toBeUndefined();
    expect(openEmergencyFund([goal('emergency_fund', 'abandoned')])).toBeUndefined();
    expect(openEmergencyFund([goal('emergency_fund', 'paused')])).toBeDefined();
  });

  it('says every cadence in every language, and the formula names months, monthly and target', () => {
    for (const locale of LOCALES) {
      const e = MESSAGES[locale].goals.emergency;
      expect(Object.keys(e.cadences).sort()).toEqual(['biweekly', 'monthly', 'twice_monthly', 'yearly']);
      for (const key of ['{months}', '{monthly}', '{target}']) expect(e.formula).toContain(key);
    }
  });
});

describe('US-031 the asset register on the page', () => {
  it('takes zero as a real valuation, unlike a payment; anything else follows the money rules', () => {
    expect(parseValuationToMinor('0', 'es')).toBe('0');
    expect(parseValuationToMinor('RD$ 0.00', 'es')).toBe('0');
    expect(parseValuationToMinor('820,000', 'es')).toBe('82000000');
    expect(parseValuationToMinor('abc', 'es')).toBeNull();
    expect(parseAmountToMinor('0', 'es')).toBeNull();
  });

  it('names every category, basis and standing in every language', () => {
    for (const locale of LOCALES) {
      const a = MESSAGES[locale].assets;
      expect(Object.keys(a.categories).sort()).toEqual([...ASSET_CATEGORIES].sort());
      expect(Object.keys(a.bases).sort()).toEqual([...VALUATION_BASES].sort());
      expect(Object.keys(a.standing).sort()).toEqual(['estimated', 'unvalued', 'valued']);
    }
  });
});

describe('US-032 net worth on the page', () => {
  it('takes a real date from the URL, never a future one; anything else is today', () => {
    expect(asOfFromParam('2026-10-15', '2026-11-14')).toBe('2026-10-15');
    expect(asOfFromParam('2026-11-20', '2026-11-14')).toBe('2026-11-14');
    expect(asOfFromParam('mañana', '2026-11-14')).toBe('2026-11-14');
    expect(asOfFromParam(undefined, '2026-11-14')).toBe('2026-11-14');
    expect(asOfFromParam(['2026-10-01'], '2026-11-14')).toBe('2026-11-14');
  });

  it('AC-06.3: the coverage line names how many of how many, in every language', () => {
    for (const locale of LOCALES) {
      const c = MESSAGES[locale].netWorth.coverage;
      expect(format(c, { withValue: '6', total: '9' })).toMatch(/6.*9/);
    }
    expect(format(MESSAGES.es.netWorth.coverage, { withValue: '6', total: '9' })).toBe('6 de 9 bienes con valor');
  });
});

describe('US-035 paying members back on the page', () => {
  it('offers only money the whole household shares to pay a member back from', () => {
    const base = { parentId: null, code: '', templateKey: null, name: 'x', isGroup: false, archived: false, balanceMinor: '0' };
    const list = [
      { ...base, id: 'shared', type: 'asset' as const, moneyKind: 'bank' as const, visibility: 'space' as const },
      { ...base, id: 'mine', type: 'asset' as const, moneyKind: 'cash' as const, visibility: 'private' as const },
      { ...base, id: 'two', type: 'asset' as const, moneyKind: 'savings' as const, visibility: 'selected' as const },
      { ...base, id: 'food', type: 'expense' as const, moneyKind: null, visibility: 'space' as const },
    ];
    expect(householdMoney(list).map((a) => a.id)).toEqual(['shared']);
  });
});

describe('US-036 contributions on the page', () => {
  it('offers one\u2019s own household-wide money as a source — not others\u2019, not private, not a card', () => {
    const base = { parentId: null, code: '', templateKey: null, name: 'x', isGroup: false, archived: false, balanceMinor: '0' };
    const list = [
      { ...base, id: 'mine', type: 'asset' as const, moneyKind: 'bank' as const, visibility: 'space' as const, ownerUserId: 'luis' },
      { ...base, id: 'theirs', type: 'asset' as const, moneyKind: 'bank' as const, visibility: 'space' as const, ownerUserId: 'ana' },
      { ...base, id: 'private', type: 'asset' as const, moneyKind: 'cash' as const, visibility: 'private' as const, ownerUserId: 'luis' },
      { ...base, id: 'card', type: 'liability' as const, moneyKind: 'credit_card' as const, visibility: 'space' as const, ownerUserId: 'luis' },
    ];
    expect(ownSharedMoney(list, 'luis').map((a) => a.id)).toEqual(['mine']);
  });
});

describe('US-037 dependents on the page', () => {
  it('offers a category that is free, or already theirs — never one that is someone else\u2019s', () => {
    const cats = [{ id: 'school' }, { id: 'health' }, { id: 'food' }];
    const d = (id: string, categories: string[]) => ({ id, categories: categories.map((c) => ({ id: c, monthMinor: '0', last12Minor: '0' })) }) as never;
    const list = [d('sofia', ['school']), d('abuela', ['health'])];
    expect(freeCategories(cats, list).map((c) => c.id)).toEqual(['food']);
    expect(freeCategories(cats, list, 'sofia').map((c) => c.id)).toEqual(['school', 'food']);
  });

  it('names every relationship in every language', () => {
    for (const locale of LOCALES) expect(Object.keys(MESSAGES[locale].dependents.relationships).sort()).toEqual([...RELATIONSHIPS].sort());
  });
});

describe('US-038 support for relatives on the page', () => {
  it('names a destination country in the reader\u2019s language', () => {
    expect(countryName('US', 'es')).toBe('Estados Unidos');
    expect(countryName('ES', 'en')).toBe('Spain');
    expect(countryName('PR', 'fr')).toBe('Porto Rico');
  });

  it('every recordable kind has a name in every language', () => {
    for (const locale of LOCALES) for (const k of RECORDABLE_KINDS) expect(MESSAGES[locale].obligations.kinds[k]).toBeTruthy();
  });
});

describe('US-039 shares of a household bill on the page', () => {
  it('shows basis points as percentages and reads them back exactly', () => {
    expect(bpsToPercentText(6000)).toBe('60');
    expect(bpsToPercentText(3333)).toBe('33.33');
    expect(bpsToPercentText(5050)).toBe('50.5');
    expect(percentTextToBps('60')).toBe(6000);
    expect(percentTextToBps('33,33')).toBe(3333);
    expect(percentTextToBps('0')).toBeNull();
    expect(percentTextToBps('101')).toBeNull();
    expect(percentTextToBps('abc')).toBeNull();
  });
});

describe('US-041 sales on the page', () => {
  it('reads quantities and computes line amounts exactly as the API does', () => {
    expect(parseQuantity('1,5')).toBe(1500n);
    expect(parseQuantity('0.250')).toBe(250n);
    expect(parseQuantity('1.2345')).toBeNull();
    expect(parseQuantity('0')).toBeNull();
    expect(lineAmount(1500n, 33333n)).toBe(50000n);
    expect(quantityText(250n)).toBe('0.25');
  });

  it('accepts an RNC or a cédula with their dashes', () => {
    expect(cleanTaxId('1-31-23456-7')).toBe('131234567');
    expect(cleanTaxId('001-1234567-8')).toBe('00112345678');
    expect(cleanTaxId('123')).toBeNull();
    // The check digit catches a mistyped number: 1-01-01063-2 is a real RNC; change one digit and it fails.
    expect(taxIdCheckDigitOk('101010632')).toBe(true);
    expect(taxIdCheckDigitOk('101010642')).toBe(false);
    expect(taxIdCheckDigitOk('00113918254')).toBe(true);
    expect(taxIdCheckDigitOk('00113918253')).toBe(false);
    expect(taxIdCheckDigitOk('123')).toBeNull();
    expect(formatTaxId('101010632')).toBe('1-01-01063-2');
    expect(formatTaxId('00113918254')).toBe('001-1391825-4');
    // Ley 139-97: a holiday or a weekend is not worked; the next working day skips both.
    const hols = [{ observedOn: '2026-12-25', key: 'christmas' as const, originalOn: '2026-12-25' }];
    expect(nonWorkingDay('2026-12-25', hols)).toEqual({ reason: 'holiday', holiday: 'christmas', nextWorkingDay: '2026-12-28' });
    expect(nonWorkingDay('2026-11-22', hols)).toEqual({ reason: 'sunday', holiday: null, nextWorkingDay: '2026-11-23' });
    expect(nonWorkingDay('2026-11-23', hols)).toBeNull();
  });
});

describe('US-043 ageing on the page', () => {
  it('takes a real past date from the URL, otherwise today', () => {
    expect(ageingDate('2026-03-20', '2026-11-14')).toBe('2026-03-20');
    expect(ageingDate('2026-12-01', '2026-11-14')).toBe('2026-11-14');
    expect(ageingDate('ayer', '2026-11-14')).toBe('2026-11-14');
  });

  it('names every bucket in every language', () => {
    for (const locale of LOCALES) expect(Object.keys(MESSAGES[locale].ageing.buckets).sort()).toEqual([...AGEING_BUCKETS].sort());
  });
});

describe('US-045 write-offs on the page', () => {
  it('names every write-off reason in every language', () => {
    for (const locale of LOCALES) expect(Object.keys(MESSAGES[locale].writeOff.reasons).sort()).toEqual([...WRITE_OFF_REASONS].sort());
  });
});

describe('US-046 controls on the page', () => {
  it('names both control accounts in every language', () => {
    for (const locale of LOCALES) expect(Object.keys(MESSAGES[locale].controls.names).sort()).toEqual([...CONTROLS].sort());
  });
});

describe('US-047 stock on the page', () => {
  it('names both item kinds in every language', () => {
    for (const locale of LOCALES) expect(Object.keys(MESSAGES[locale].inventory.form.kinds).sort()).toEqual([...ITEM_KINDS].sort());
    // US-048: every reason has a label, and only reasons that exist can add stock.
    for (const locale of LOCALES) expect(Object.keys(MESSAGES[locale].inventory.reasons).sort()).toEqual([...ADJUSTMENT_REASONS].sort());
    expect(REASONS_THAT_ADD.every((r) => ADJUSTMENT_REASONS.includes(r))).toBe(true);
    // US-049: every petty-cash movement has a label.
    for (const locale of LOCALES) expect(Object.keys(MESSAGES[locale].pettyCash.kinds).sort()).toEqual([...PETTY_CASH_MOVEMENT_KINDS].sort());
    // US-050: every unreadable reason, reconciliation state and variance reason has a label.
    for (const locale of LOCALES) {
      const r = MESSAGES[locale].reconciliation;
      expect(Object.keys(r.reasons).sort()).toEqual([...UNREADABLE_REASONS].sort());
      expect(Object.keys(r.rec.states).sort()).toEqual([...RECONCILIATION_STATES].sort());
      expect(Object.keys(r.rec.varianceReasons).sort()).toEqual([...VARIANCE_REASONS].sort());
    }
    // US-051: every till status has a label; a count by bill and coin adds up exactly, and refuses what is not a peso.
    for (const locale of LOCALES) expect(Object.keys(MESSAGES[locale].till.status).sort()).toEqual([...TILL_STATUSES].sort());
    expect(DENOMINATIONS.DOP![0]).toBe(200000);
    expect(denominationTotal('DOP', { '200000': 1, '10000': 2, '2500': 1, '1000': 2, '500': 1 })).toBe(225000n);
    expect(denominationTotal('DOP', { '30000': 1 })).toBeNull();
    expect(denominationTotal('XYZ', {})).toBeNull();
    // US-052: every carry group has a label, and the month before January is last December.
    for (const locale of LOCALES) expect(Object.keys(MESSAGES[locale].rollover.groups).sort()).toEqual([...CARRY_GROUPS].sort());
    expect(previousMonth('2026-01')).toBe('2025-12');
    expect(previousMonth('2026-11')).toBe('2026-10');
    // US-062 / FR-130: storage reads in units a person knows.
    expect(sizeText(5 * 1024 * 1024, 'es')).toBe('5 MB');
    expect(sizeText(200 * 1024 * 1024, 'en')).toBe('200 MB');
    expect(sizeText(1536, 'en')).toBe('1.5 KB');
    expect(sizeText(24, 'fr')).toBe('24 B');
    // US-064: every kind of link is named, and each leads to where that thing lives.
    for (const locale of LOCALES) expect(Object.keys(MESSAGES[locale].library.kindOf).sort()).toEqual([...ATTACHMENT_TARGETS].sort());
    expect(targetHref({ kind: 'entry', id: 'e1' })).toBe('/libro/asientos/e1');
    expect(targetHref({ kind: 'asset', id: 'a1' })).toBe('/bienes');
    // US-059: steps move one at a time, and the path is chosen only once.
    expect(neighbours('money')).toEqual({ next: 'income', back: null });
    expect(neighbours('commitments')).toEqual({ next: 'done', back: 'income' });
    expect(neighbours('done')).toEqual({ next: null, back: 'commitments' });
    // US-054 / AC-10.2: every check and every blocker has words in every language.
    for (const locale of LOCALES) {
      expect(Object.keys(MESSAGES[locale].periodClose.checks).sort()).toEqual([...CLOSE_CHECKS].sort());
      expect(Object.keys(MESSAGES[locale].periodClose.blockers).sort()).toEqual([...BLOCKER_KINDS].sort());
      // US-056: every kind of change after a close has a label.
      expect(Object.keys(MESSAGES[locale].periodClose.changeKinds).sort()).toEqual([...CHANGE_KINDS].sort());
      // US-057: every month state has words, and the year has twelve months in every language.
      expect(Object.keys(MESSAGES[locale].yearReview.states).sort()).toEqual([...MONTH_STATES].sort());
      expect(MESSAGES[locale].yearReview.monthNames).toHaveLength(12);
      // US-058 / FR-114: every reason a comparison can be absent is explained.
      expect(Object.keys(MESSAGES[locale].yearReview.comparisons.absent).sort()).toEqual([...COMPARISON_ABSENCES].sort());
      // US-060: every row status and refusal on a notebook page is explained.
      expect(Object.keys(MESSAGES[locale].notebook.statuses).sort()).toEqual([...ROW_STATUSES].sort());
      expect(Object.keys(MESSAGES[locale].notebook.reasons).sort()).toEqual([...ROW_REASONS].sort());
      // US-061: every column a file can be mapped to, and every refusal, has words.
      expect(Object.keys(MESSAGES[locale].fileImport.columns).sort()).toEqual([...MAPPED_COLUMNS].sort());
      expect(Object.keys(MESSAGES[locale].fileImport.refusedReasons).sort()).toEqual([...ROW_REASONS].sort());
      // US-063: the package's own words, exactly the ones the API's EvidenceLabels takes.
      expect(Object.keys(MESSAGES[locale].evidence.pack).sort()).toEqual(
        ['title', 'period', 'generated', 'entries', 'documents', 'date', 'description', 'account', 'debit', 'credit', 'noDocuments', 'version', 'verify'].sort(),
      );
      // US-065: every spreadsheet on offer is named.
      expect(Object.keys(MESSAGES[locale].exportData.entities).sort()).toEqual([...EXPORT_CSV_ENTITIES].sort());
      // US-067: every record kind named in the trail, every filter and action has words.
      expect(Object.keys(MESSAGES[locale].audit.objects).sort()).toEqual([...AUDIT_OBJECTS].sort());
      expect(Object.keys(MESSAGES[locale].audit.filters).sort()).toEqual([...AUDIT_FILTERS].sort());
      expect(Object.keys(MESSAGES[locale].audit.actions).sort()).toEqual(['delete', 'insert', 'update']);
      expect(auditHref('journal_entries', 'abc')).toBe('/libro/asientos/abc');
      expect(auditHref('customers', 'abc')).toBeNull();
      // US-068: every deletion refusal and every kept item has words.
      expect(Object.keys(MESSAGES[locale].deletion.errors).sort()).toEqual([...DELETION_ERRORS, 'generic'].sort());
      expect(Object.keys(MESSAGES[locale].deletion.retained).sort()).toEqual([...RETAINED_AFTER_DELETION].sort());
      // US-066: every refusal a restore can give has words, and so does anything else.
      expect(Object.keys(MESSAGES[locale].exportData.restore.errors).sort()).toEqual([...RESTORE_ERRORS, 'generic'].sort());
      // US-059: every path and step of onboarding has words.
      expect(Object.keys(MESSAGES[locale].onboarding.paths).sort()).toEqual([...ONBOARDING_PATHS].sort());
      expect(Object.keys(MESSAGES[locale].onboarding.stepNames).sort()).toEqual([...ONBOARDING_STEPS].sort());
    }
  });

  it('turns minor units back into what a person types', () => {
    expect(minorToInput('80000', 'es')).toBe('800.00');
    expect(minorToInput('5', 'fr')).toBe('0,05');
  });
});

describe('US-069 a spend in seconds', () => {
  const acc = (id: string, moneyKind: string | null = null) => ({ id, moneyKind }) as unknown as Parameters<typeof rankCategories>[0][number];
  const spend = (cats: string[], createdAt: string, paymentAccountId = 'bank') => ({ lines: cats.map((c, i) => ({ lineNo: i + 1, categoryAccountId: c, amountMinor: '1' })), createdAt, paymentAccountId });

  it('puts the categories used most first, the most recent breaking a tie, then the rest in order', () => {
    const cats = ['food', 'housing', 'transport', 'health', 'education'].map((c) => acc(c));
    const recent = [spend(['transport'], '2026-11-10'), spend(['health'], '2026-11-12'), spend(['transport'], '2026-11-01'), spend(['food', 'health'], '2026-11-05')];
    expect(rankCategories(cats, recent).map((c) => c.id)).toEqual(['health', 'transport', 'food', 'housing', 'education']);
    expect(rankCategories(cats, []).map((c) => c.id)).toEqual(['food', 'housing', 'transport', 'health', 'education']);
    expect(QUICK_CATEGORIES).toBeGreaterThanOrEqual(4);
  });

  it('already knows what it was paid with: this device’s last choice, else the last spend, else cash', () => {
    const payers = [acc('bank', 'bank'), acc('cash', 'cash'), acc('card', 'credit_card')];
    expect(defaultPayer(payers, 'card', [])).toBe('card');
    expect(defaultPayer(payers, 'gone', [{ paymentAccountId: 'bank' }])).toBe('bank');
    expect(defaultPayer(payers, null, [])).toBe('cash');
    expect(defaultPayer([acc('bank', 'bank')], null, [])).toBe('bank');
    expect(defaultPayer([], null, [])).toBe('');
  });

  it('every refusal on the capture screen has words', () => {
    for (const locale of LOCALES) {
      expect(Object.keys(MESSAGES[locale].capture.errors).sort()).toEqual(['amount', 'category', 'generic', 'network', 'payer', 'photoSize', 'photoType']);
    }
  });
});

describe('US-071 the adapter: native on the desktop, the web everywhere else', () => {
  const store = (keys: string[]) => {
    const data = new Map(keys.map((k) => [k, '1']));
    return { get length() { return data.size; }, key: (i: number) => [...data.keys()][i] ?? null, removeItem: (k: string) => void data.delete(k), data };
  };

  it('AC-13.2: without the shell there is no adapter, and the web behaviour is what happens', async () => {
    expect(desktop({})).toBeNull();
    // A half-present adapter is not trusted either.
    expect(desktop({ ufeNative: { info: async () => null } })).toBeNull();
    const s = store(['ufe.capture.payer.s1', 'ufe.other', 'tema']);
    await forgetDevice({ localStorage: s });
    expect([...s.data.keys()]).toEqual(['tema']);
  });

  it('in the shell, files go through its save dialog and sign-out clears its whole store', async () => {
    const calls: string[] = [];
    const ufeNative = {
      info: async () => ({ shell: 'desktop' as const, version: '1.0.0', platform: 'darwin' }),
      saveFile: async (name: string, data: ArrayBuffer) => (calls.push(`save:${name}:${data.byteLength}`), { saved: true }),
      signedOut: async () => (calls.push('cleared'), { cleared: true }),
      pickFile: async () => null,
    };
    expect(desktop({ ufeNative })).not.toBeNull();
    expect(await saveFile('ufe-todo.zip', new Blob(['abc']), { ufeNative })).toBe('saved');
    await forgetDevice({ ufeNative, localStorage: store(['ufe.x']) });
    expect(calls).toEqual(['save:ufe-todo.zip:3', 'cleared']);
    const cancelled = { ...ufeNative, saveFile: async () => ({ saved: false }) };
    expect(await saveFile('a.csv', new Blob(['x']), { ufeNative: cancelled })).toBe('cancelled');
  });

  it('names a download as the server suggests', () => {
    expect(filenameOf('attachment; filename="ufe-business-colmado-2026-11-14.zip"', 'x.zip')).toBe('ufe-business-colmado-2026-11-14.zip');
    expect(filenameOf("attachment; filename*=UTF-8''Factura%20%C3%91.pdf", 'x')).toBe('Factura Ñ.pdf');
    expect(filenameOf(null, 'entries.csv')).toBe('entries.csv');
  });
});

describe('US-072 files from this computer', () => {
  const fakeDoc = () => {
    let listener: ((e: Event) => void) | null = null;
    return {
      addEventListener: (_t: string, l: (e: Event) => void) => void (listener = l),
      removeEventListener: () => void (listener = null),
      click: (target: unknown) => {
        const e = new Event('click', { cancelable: true });
        Object.defineProperty(e, 'target', { value: target });
        listener?.(e);
        return e;
      },
      get listening() {
        return listener !== null;
      },
    };
  };
  const input = (accept = 'image/jpeg,application/pdf') => {
    const events: string[] = [];
    return { tagName: 'INPUT', type: 'file', disabled: false, accept, dataset: {} as Record<string, string>, files: null as unknown, dispatchEvent: (e: Event) => (events.push(e.type), true), events };
  };
  const adapter = (pickFile: (accept: string) => Promise<unknown>) => ({
    ufeNative: { info: async () => null, saveFile: async () => ({ saved: true }), signedOut: async () => ({ cleared: true }), pickFile } as never,
  });

  it('AC-13.2: in a browser nothing is intercepted — the browser’s own picker opens', () => {
    const doc = fakeDoc();
    installFilePicker(doc as never, {});
    expect(doc.listening).toBe(false);
  });

  it('FR-147: in the shell, a file input opens the native dialog and the chosen file reaches the form as a browser would hand it', async () => {
    const doc = fakeDoc();
    const asked: string[] = [];
    const h = adapter(async (accept) => (asked.push(accept), { name: 'factura.pdf', type: 'application/pdf', data: new TextEncoder().encode('%PDF-1.7').buffer }));
    let given: File | null = null;
    const stop = installFilePicker(doc as never, h, () => {}, (f) => ((given = f), ['list']));
    const el = input();
    const click = doc.click(el);
    expect(click.defaultPrevented).toBe(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(asked).toEqual(['image/jpeg,application/pdf']);
    expect(given!.name).toBe('factura.pdf');
    expect(given!.type).toBe('application/pdf');
    expect(await given!.text()).toBe('%PDF-1.7');
    expect(el.files).toEqual(['list']);
    expect(el.events).toEqual(['change']);
    // Other clicks are left alone.
    expect(doc.click({ tagName: 'BUTTON' }).defaultPrevented).toBe(false);
    stop();
    expect(doc.listening).toBe(false);
  });

  it('a cancelled pick changes nothing; one too large is named and never handed over', async () => {
    const doc = fakeDoc();
    const big: string[] = [];
    installFilePicker(doc as never, adapter(async () => ({ error: 'too_large', name: 'video.mov', size: 9e9 })), (n) => big.push(n), () => ['x']);
    const el = input('');
    doc.click(el);
    await new Promise((r) => setTimeout(r, 0));
    expect(big).toEqual(['video.mov']);
    expect(el.events).toEqual([]);
    const doc2 = fakeDoc();
    installFilePicker(doc2 as never, adapter(async () => null), () => {}, () => ['x']);
    const el2 = input();
    doc2.click(el2);
    await new Promise((r) => setTimeout(r, 0));
    expect(el2.events).toEqual([]);
    expect(el2.files).toBeNull();
  });

  it('a file too large is named in every language', () => {
    for (const locale of LOCALES) expect(MESSAGES[locale].desktop.tooLarge).toContain('{name}');
  });
});

describe('US-074 plans on the page', () => {
  it('names every plan, capability and never-gated thing, in every language', () => {
    for (const locale of LOCALES) {
      const m = MESSAGES[locale].plans;
      expect(Object.keys(m.names).sort()).toEqual([...PLANS].sort());
      expect(Object.keys(m.capabilities).sort()).toEqual([...CAPABILITIES].sort());
      expect(Object.keys(m.never).sort()).toEqual([...NEVER_GATED].sort());
    }
  });

  it('a page is a preview only where the thing exists for this space and the plan lacks it', () => {
    const gratis = { capabilities: [] as Capability[] };
    expect(previewOn('/ventas', { ...gratis, kind: 'business' }, CAPABILITY_KINDS)).toBe('business');
    expect(previewOn('/ventas', { ...gratis, kind: 'personal' }, CAPABILITY_KINDS)).toBeNull();
    expect(previewOn('/dependientes', { ...gratis, kind: 'personal' }, CAPABILITY_KINDS)).toBe('dependents');
    expect(previewOn('/libro', { ...gratis, kind: 'business' }, CAPABILITY_KINDS)).toBeNull();
    expect(previewOn('/ventas', { capabilities: ['business'], kind: 'business' }, CAPABILITY_KINDS)).toBeNull();
    // Every page named here exists, and every capability has at least one page.
    for (const path of Object.keys(PAGE_CAPABILITY)) expect(NAV.flatMap((g) => g.items.map((i) => i.href)), path).toContain(path);
    expect(new Set(Object.values(PAGE_CAPABILITY))).toEqual(new Set(CAPABILITIES.filter((c) => c !== 'members')));
  });
});

describe('US-075 the price page and checkout', () => {
  it('names every cadence, way to pay, disclosure and refusal, in every language', () => {
    for (const locale of LOCALES) {
      const t = MESSAGES[locale].pricing;
      expect(Object.keys(t.cadences)).toEqual([...CADENCES]);
      expect(Object.keys(t.every)).toEqual([...CADENCES]);
      expect(Object.keys(t.methods).sort()).toEqual([...PAYMENT_METHODS].sort());
      expect(Object.keys(t.ack).sort()).toEqual([...DISCLOSURES].sort());
      expect(Object.keys(t.errors).sort()).toEqual([...CHECKOUT_ERRORS, 'generic'].sort());
      expect(t.renewal.length).toBeGreaterThan(40);
      expect(t.cancel.length).toBeGreaterThan(40);
      // US-076: the charge days, the card step and every way it can fail.
      expect(Object.keys(t.card.anchors).sort()).toEqual([...ANCHORS].sort());
      expect(Object.keys(t.card.errors).sort()).toEqual([...CARD_ERRORS, 'generic'].sort());
      expect(Object.keys(t.card.statuses).sort()).toEqual(['failed', 'pending', 'succeeded']);
    }
  });
});

describe('US-081 guidance on the page', () => {
  it('names every category and audience, in every language, and says it is education', () => {
    for (const locale of LOCALES) {
      const g = MESSAGES[locale].guidance;
      expect(Object.keys(g.categories)).toEqual([...GUIDANCE_CATEGORIES]);
      expect(Object.keys(g.audiences)).toEqual([...GUIDANCE_AUDIENCES]);
      expect(g.stale).toContain('{date}');
    }
  });
});

describe('US-083 the notification centre', () => {
  it('says what changed and what it asks for every kind, in every language', () => {
    for (const locale of LOCALES) {
      const k = MESSAGES[locale].notifications.kinds;
      expect(Object.keys(k).sort()).toEqual([...NOTIFICATION_KINDS].sort());
      for (const kind of NOTIFICATION_KINDS) expect(k[kind].asks.length, `${locale} ${kind}`).toBeGreaterThan(10);
    }
  });

  it('only ever leads to a page of this app', () => {
    expect(safeHref('/compromisos#ob-1')).toBe('/compromisos#ob-1');
    expect(safeHref('https://evil.test/')).toBe('/avisos');
    expect(safeHref('//evil.test/')).toBe('/avisos');
    expect(safeHref('/\\evil.test')).toBe('/avisos');
  });
});

describe('US-084 choosing which notices come', () => {
  it('FR-171: names every category and every way of getting it, in every language', () => {
    for (const locale of LOCALES) {
      const p = MESSAGES[locale].notifications.prefs;
      expect(Object.keys(p.categories)).toEqual([...NOTIFICATION_CATEGORIES]);
      expect(Object.keys(p.modes)).toEqual([...DELIVERY_MODES]);
      expect(MESSAGES[locale].notifications.digest.title).toContain('{date}');
      expect(MESSAGES[locale].notifications.kinds.digest.changed).toContain('{n}');
    }
  });

  it('a personal space has no one to join it — so no such choice there', () => {
    expect(categoriesFor('personal')).not.toContain('members');
    expect(categoriesFor('household')).toContain('members');
  });
});

describe('US-104 the consent screen', () => {
  it('FR-229: for every scope, what is read and what is kept — and every heading — in every language', () => {
    for (const locale of LOCALES) {
      const t = MESSAGES[locale].connections;
      expect(Object.keys(t.scopes)).toEqual([...CONNECTION_SCOPES]);
      for (const s of CONNECTION_SCOPES) {
        expect(t.scopes[s].reads.length, `${locale} ${s}`).toBeGreaterThan(10);
        expect(t.scopes[s].stores.length, `${locale} ${s}`).toBeGreaterThan(10);
      }
      expect(Object.keys(t.status)).toEqual([...CONNECTION_STATUSES]);
      for (const k of CONSENT_ERRORS) expect(t.consent.errors[k].length).toBeGreaterThan(10);
      // Who asks, what is read, how often, what is kept, who sees it, how to stop.
      for (const h of [t.consent.who, t.consent.what, t.consent.how, t.consent.stored, t.consent.sees, t.consent.stop]) expect(h.length).toBeGreaterThan(3);
      expect(t.consent.stopText).toContain('{date}');
    }
  });
});

describe('US-105 ending and pausing a connection', () => {
  it('FR-236: every reason a connection ends or pauses, and who did it, has words in every language', () => {
    for (const locale of LOCALES) {
      const t = MESSAGES[locale].connections;
      expect(Object.keys(t.reasons).sort()).toEqual([...USER_REVOKE_REASONS, ...SUSPENSION_REASONS].sort());
      expect(Object.keys(t.endedBy)).toEqual(['user', 'provider', 'platform']);
      expect(t.endedBy.user).toContain('{who}');
      expect(t.disconnect.confirm).toContain('{provider}');
    }
  });
});

describe('US-106 whose accounts a connection reads', () => {
  it('FR-233: the notice and the list say whose accounts, in every language — and provider data is a spreadsheet of its own', () => {
    for (const locale of LOCALES) {
      const t = MESSAGES[locale].connections;
      expect(Object.keys(t.consent.holder).sort()).toEqual([...ACCOUNT_HOLDERS].sort());
      expect(Object.keys(t.holders).sort()).toEqual([...ACCOUNT_HOLDERS].sort());
      expect(MESSAGES[locale].exportData.entities.provider_facts.length).toBeGreaterThan(5);
    }
    expect(EXPORT_CSV_ENTITIES).toContain('provider_facts');
  });
});
