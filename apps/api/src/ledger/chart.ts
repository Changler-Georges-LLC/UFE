import type { Database } from '../db/database';
import { AccountVisibility, accounts, MoneyKind, SpaceKind } from '../db/schema';
import { CHART_TEMPLATES } from './chart-templates';

type Executor = Pick<Database, 'insert'>;

/**
 * US-033 / FR-069, FR-070: who can read a new account. A personal space is private to its owner
 * (EDS 1.4). In a household, money is private to the member who added it until they share it —
 * joining a household does not mean surrendering privacy (AC-07.1); categories are the household's.
 * A business's accounts are the business's.
 */
export function initialVisibility(kind: SpaceKind, moneyKind: MoneyKind | null | undefined): AccountVisibility {
  if (kind === 'personal') return 'private';
  if (kind === 'household' && moneyKind) return 'private';
  return 'space';
}

/** FR-021: called inside the transaction that creates a space, so no space exists without a chart. */
export async function seedChart(
  db: Executor,
  space: { id: string; kind: SpaceKind; functionalCurrency: string; ownerUserId: string },
  now: Date,
): Promise<void> {
  const ids = new Map<string, string>();
  // Templates list groups first, so every parent exists before its children.
  for (const t of CHART_TEMPLATES[space.kind]) {
    const parentId = t.parent ? ids.get(t.parent) : undefined;
    if (t.parent && !parentId) throw new Error(`chart template ${space.kind}: parent ${t.parent} missing for ${t.key}`);
    const [row] = await db
      .insert(accounts)
      .values({
        spaceId: space.id,
        parentId: parentId ?? null,
        code: t.code,
        type: t.type,
        templateKey: t.key,
        isGroup: t.group ?? false,
        moneyKind: t.moneyKind ?? null,
        visibility: initialVisibility(space.kind, t.moneyKind),
        ownerUserId: space.ownerUserId,
        currency: space.functionalCurrency,
        createdAt: now,
      })
      .returning({ id: accounts.id });
    ids.set(t.key, row!.id);
  }
}

/**
 * SQL that gives every existing space of `kind` the template chart, used once by migration 0005
 * for spaces created before the ledger existed. Kept beside `seedChart` so both read one template.
 */
export function chartBackfillSql(kind: SpaceKind): string {
  return CHART_TEMPLATES[kind]
    .map((t) => {
      const parent = t.parent
        ? `(SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = '${t.parent}')`
        : 'NULL';
      return (
        `INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)\n` +
        `SELECT s.id, ${parent}, '${t.code}', '${t.type}', '${t.key}', ${t.group ? 'true' : 'false'}, s.functional_currency, s.created_at\n` +
        `FROM spaces s WHERE s.kind = '${kind}'\n` +
        `  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = '${t.key}');`
      );
    })
    .join('--> statement-breakpoint\n');
}
