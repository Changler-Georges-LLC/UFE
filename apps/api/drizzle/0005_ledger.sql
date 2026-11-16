CREATE TABLE "accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"parent_id" uuid,
	"code" text NOT NULL,
	"type" text NOT NULL,
	"template_key" text,
	"name" text,
	"is_group" boolean DEFAULT false NOT NULL,
	"currency" text NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "accounts_type_known" CHECK ("accounts"."type" in ('asset', 'liability', 'equity', 'income', 'expense')),
	CONSTRAINT "accounts_named" CHECK ("accounts"."name" is not null or "accounts"."template_key" is not null),
	CONSTRAINT "accounts_currency_iso" CHECK ("accounts"."currency" ~ '^[A-Z]{3}$')
);
--> statement-breakpoint
CREATE TABLE "journal_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"entry_date" date NOT NULL,
	"description" text NOT NULL,
	"currency" text NOT NULL,
	"source" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_hash" text NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"reverses_entry_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "journal_entries_source_known" CHECK ("journal_entries"."source" in ('manual', 'import', 'provider', 'recurring', 'close', 'payroll', 'correction', 'system')),
	CONSTRAINT "journal_entries_currency_iso" CHECK ("journal_entries"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "journal_entries_description_present" CHECK (length(btrim("journal_entries"."description")) > 0)
);
--> statement-breakpoint
CREATE TABLE "journal_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"entry_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"account_id" uuid NOT NULL,
	"direction" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	CONSTRAINT "journal_lines_direction_known" CHECK ("journal_lines"."direction" in ('debit', 'credit')),
	CONSTRAINT "journal_lines_amount_positive" CHECK ("journal_lines"."amount_minor" > 0)
);
--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_parent_id_accounts_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_reverses_entry_id_journal_entries_id_fk" FOREIGN KEY ("reverses_entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_entry_id_journal_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "accounts_space_code_key" ON "accounts" USING btree ("space_id","code");--> statement-breakpoint
CREATE INDEX "accounts_space_idx" ON "accounts" USING btree ("space_id");--> statement-breakpoint
CREATE UNIQUE INDEX "journal_entries_idempotency_key" ON "journal_entries" USING btree ("space_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "journal_entries_space_date_idx" ON "journal_entries" USING btree ("space_id","entry_date");--> statement-breakpoint
CREATE UNIQUE INDEX "journal_lines_entry_line_key" ON "journal_lines" USING btree ("entry_id","line_no");--> statement-breakpoint
CREATE INDEX "journal_lines_account_idx" ON "journal_lines" USING btree ("account_id");--> statement-breakpoint
-- Hand-written: the ledger's rules live in the database, not only in application code (EDS 1.1).
-- Custom SQLSTATEs (class UF) let the API map each refusal to a typed error.

-- INV-01 / FR-015: debits equal credits, with at least two lines, checked at commit.
CREATE FUNCTION ufe_assert_entry_balanced(p_entry_id uuid) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_lines integer;
  v_debits numeric;
  v_credits numeric;
BEGIN
  SELECT count(*),
         coalesce(sum(amount_minor) FILTER (WHERE direction = 'debit'), 0),
         coalesce(sum(amount_minor) FILTER (WHERE direction = 'credit'), 0)
    INTO v_lines, v_debits, v_credits
    FROM journal_lines WHERE entry_id = p_entry_id;
  IF v_lines < 2 THEN
    RAISE EXCEPTION 'journal entry % has % line(s); at least two are required', p_entry_id, v_lines
      USING ERRCODE = 'UF001';
  END IF;
  IF v_debits <> v_credits THEN
    RAISE EXCEPTION 'journal entry % does not balance: debits % <> credits %', p_entry_id, v_debits, v_credits
      USING ERRCODE = 'UF001';
  END IF;
END $$;
--> statement-breakpoint
CREATE FUNCTION ufe_check_balance_from_entry() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM ufe_assert_entry_balanced(NEW.id);
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE FUNCTION ufe_check_balance_from_line() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM ufe_assert_entry_balanced(NEW.entry_id);
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER journal_entries_balanced
  AFTER INSERT ON journal_entries DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION ufe_check_balance_from_entry();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER journal_lines_balanced
  AFTER INSERT ON journal_lines DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION ufe_check_balance_from_line();
--> statement-breakpoint

-- INV-02 / FR-016: a written entry is never updated or deleted, at any layer. Corrections are reversals.
CREATE FUNCTION ufe_refuse_ledger_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% on % is not allowed: journal entries are immutable; correct with a reversal', TG_OP, TG_TABLE_NAME
    USING ERRCODE = 'UF002';
END $$;
--> statement-breakpoint
CREATE TRIGGER journal_entries_immutable BEFORE UPDATE OR DELETE ON journal_entries
  FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
CREATE TRIGGER journal_lines_immutable BEFORE UPDATE OR DELETE ON journal_lines
  FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
CREATE TRIGGER journal_entries_no_truncate BEFORE TRUNCATE ON journal_entries
  FOR EACH STATEMENT EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
CREATE TRIGGER journal_lines_no_truncate BEFORE TRUNCATE ON journal_lines
  FOR EACH STATEMENT EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint

-- A line posts only to a postable account of the entry's own space (FR-005: ledgers never mix).
CREATE FUNCTION ufe_check_line_account() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_entry_space uuid;
  v_account accounts%ROWTYPE;
BEGIN
  SELECT space_id INTO v_entry_space FROM journal_entries WHERE id = NEW.entry_id;
  SELECT * INTO v_account FROM accounts WHERE id = NEW.account_id;
  IF v_account.space_id IS DISTINCT FROM v_entry_space THEN
    RAISE EXCEPTION 'account % belongs to another space', NEW.account_id USING ERRCODE = 'UF003';
  END IF;
  IF v_account.is_group THEN
    RAISE EXCEPTION 'account % is a group and cannot receive postings', NEW.account_id USING ERRCODE = 'UF004';
  END IF;
  IF v_account.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'account % is archived', NEW.account_id USING ERRCODE = 'UF004';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER journal_lines_account_check BEFORE INSERT ON journal_lines
  FOR EACH ROW EXECUTE FUNCTION ufe_check_line_account();
--> statement-breakpoint

-- An entry is in its space's functional currency (FR-024 adds transaction currencies later).
CREATE FUNCTION ufe_check_entry_currency() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.currency IS DISTINCT FROM (SELECT functional_currency FROM spaces WHERE id = NEW.space_id) THEN
    RAISE EXCEPTION 'entry currency % is not the space''s functional currency', NEW.currency USING ERRCODE = 'UF005';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER journal_entries_currency_check BEFORE INSERT ON journal_entries
  FOR EACH ROW EXECUTE FUNCTION ufe_check_entry_currency();
--> statement-breakpoint
-- Hand-written (generated from src/ledger/chart-templates.ts): FR-021 backfill.
-- Spaces created before the ledger existed receive their kind's template chart.
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, NULL, '1', 'asset', 'group_asset', true, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'personal'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'group_asset');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, NULL, '2', 'liability', 'group_liability', true, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'personal'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'group_liability');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, NULL, '3', 'equity', 'group_equity', true, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'personal'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'group_equity');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, NULL, '4', 'income', 'group_income', true, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'personal'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'group_income');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, NULL, '5', 'expense', 'group_expense', true, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'personal'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'group_expense');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_asset'), '1100', 'asset', 'cash', false, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'personal'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'cash');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_asset'), '1200', 'asset', 'bank', false, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'personal'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'bank');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_asset'), '1300', 'asset', 'savings', false, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'personal'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'savings');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_liability'), '2100', 'liability', 'credit_card', false, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'personal'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'credit_card');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_liability'), '2200', 'liability', 'loans', false, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'personal'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'loans');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_equity'), '3100', 'equity', 'opening_balance', false, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'personal'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'opening_balance');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_income'), '4100', 'income', 'salary', false, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'personal'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'salary');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_income'), '4900', 'income', 'other_income', false, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'personal'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'other_income');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_expense'), '5100', 'expense', 'food', false, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'personal'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'food');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_expense'), '5200', 'expense', 'housing', false, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'personal'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'housing');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_expense'), '5300', 'expense', 'utilities', false, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'personal'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'utilities');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_expense'), '5400', 'expense', 'transport', false, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'personal'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'transport');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_expense'), '5500', 'expense', 'health', false, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'personal'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'health');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_expense'), '5600', 'expense', 'education', false, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'personal'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'education');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_expense'), '5700', 'expense', 'family_support', false, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'personal'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'family_support');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_expense'), '5900', 'expense', 'other_expense', false, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'personal'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'other_expense');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, NULL, '1', 'asset', 'group_asset', true, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'household'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'group_asset');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, NULL, '2', 'liability', 'group_liability', true, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'household'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'group_liability');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, NULL, '3', 'equity', 'group_equity', true, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'household'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'group_equity');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, NULL, '4', 'income', 'group_income', true, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'household'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'group_income');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, NULL, '5', 'expense', 'group_expense', true, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'household'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'group_expense');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_asset'), '1100', 'asset', 'cash', false, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'household'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'cash');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_asset'), '1200', 'asset', 'household_bank', false, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'household'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'household_bank');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_asset'), '1300', 'asset', 'member_receivables', false, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'household'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'member_receivables');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_liability'), '2100', 'liability', 'member_payables', false, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'household'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'member_payables');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_equity'), '3100', 'equity', 'opening_balance', false, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'household'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'opening_balance');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_income'), '4900', 'income', 'other_income', false, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'household'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'other_income');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_expense'), '5100', 'expense', 'food', false, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'household'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'food');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_expense'), '5200', 'expense', 'housing', false, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'household'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'housing');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_expense'), '5300', 'expense', 'utilities', false, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'household'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'utilities');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_expense'), '5600', 'expense', 'education', false, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'household'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'education');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_expense'), '5500', 'expense', 'health', false, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'household'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'health');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_expense'), '5800', 'expense', 'dependents', false, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'household'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'dependents');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_expense'), '5900', 'expense', 'other_expense', false, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'household'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'other_expense');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, NULL, '1', 'asset', 'group_asset', true, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'business'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'group_asset');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, NULL, '2', 'liability', 'group_liability', true, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'business'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'group_liability');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, NULL, '3', 'equity', 'group_equity', true, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'business'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'group_equity');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, NULL, '4', 'income', 'group_income', true, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'business'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'group_income');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, NULL, '5', 'expense', 'group_expense', true, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'business'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'group_expense');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_asset'), '1100', 'asset', 'cash_register', false, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'business'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'cash_register');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_asset'), '1200', 'asset', 'bank', false, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'business'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'bank');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_asset'), '1300', 'asset', 'receivables', false, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'business'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'receivables');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_asset'), '1400', 'asset', 'inventory', false, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'business'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'inventory');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_liability'), '2100', 'liability', 'payables', false, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'business'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'payables');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_liability'), '2200', 'liability', 'loans', false, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'business'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'loans');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_equity'), '3100', 'equity', 'owner_capital', false, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'business'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'owner_capital');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_equity'), '3200', 'equity', 'owner_drawings', false, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'business'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'owner_drawings');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_income'), '4100', 'income', 'sales', false, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'business'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'sales');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_expense'), '5100', 'expense', 'cost_of_sales', false, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'business'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'cost_of_sales');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_expense'), '5200', 'expense', 'rent', false, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'business'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'rent');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_expense'), '5300', 'expense', 'utilities', false, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'business'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'utilities');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_expense'), '5400', 'expense', 'wages', false, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'business'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'wages');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_expense'), '5500', 'expense', 'bank_fees', false, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'business'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'bank_fees');--> statement-breakpoint
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, created_at)
SELECT s.id, (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_expense'), '5900', 'expense', 'other_expense', false, s.functional_currency, s.created_at
FROM spaces s WHERE s.kind = 'business'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'other_expense');
