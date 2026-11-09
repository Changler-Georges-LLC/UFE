CREATE TABLE "fx_policies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"rate_source" text NOT NULL,
	"posting_account_id" uuid NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fx_policies_version_positive" CHECK ("fx_policies"."version" >= 1),
	CONSTRAINT "fx_policies_rate_source" CHECK (length(btrim("fx_policies"."rate_source")) > 0)
);
--> statement-breakpoint
CREATE TABLE "fx_policy_accounts" (
	"space_id" uuid NOT NULL,
	"policy_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	CONSTRAINT "fx_policy_accounts_policy_id_account_id_pk" PRIMARY KEY("policy_id","account_id")
);
--> statement-breakpoint
CREATE TABLE "fx_revaluations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"policy_id" uuid NOT NULL,
	"month" text NOT NULL,
	"currency" text NOT NULL,
	"rate" text NOT NULL,
	"rate_source" text NOT NULL,
	"entry_id" uuid,
	"lines" jsonb NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fx_revaluations_month_format" CHECK ("fx_revaluations"."month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
	CONSTRAINT "fx_revaluations_currency" CHECK ("fx_revaluations"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "fx_revaluations_rate" CHECK ("fx_revaluations"."rate" ~ '^(0|[1-9][0-9]{0,6})([.][0-9]{1,6})?$')
);
--> statement-breakpoint
ALTER TABLE "journal_entries" ADD COLUMN "transaction_currency" text;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD COLUMN "fx_rate" text;--> statement-breakpoint
ALTER TABLE "journal_entries" ADD COLUMN "rate_source" text;--> statement-breakpoint
ALTER TABLE "journal_lines" ADD COLUMN "foreign_amount_minor" bigint;--> statement-breakpoint
ALTER TABLE "fx_policies" ADD CONSTRAINT "fx_policies_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fx_policies" ADD CONSTRAINT "fx_policies_posting_account_id_accounts_id_fk" FOREIGN KEY ("posting_account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fx_policies" ADD CONSTRAINT "fx_policies_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fx_policy_accounts" ADD CONSTRAINT "fx_policy_accounts_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fx_policy_accounts" ADD CONSTRAINT "fx_policy_accounts_policy_id_fx_policies_id_fk" FOREIGN KEY ("policy_id") REFERENCES "public"."fx_policies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fx_policy_accounts" ADD CONSTRAINT "fx_policy_accounts_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fx_revaluations" ADD CONSTRAINT "fx_revaluations_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fx_revaluations" ADD CONSTRAINT "fx_revaluations_policy_id_fx_policies_id_fk" FOREIGN KEY ("policy_id") REFERENCES "public"."fx_policies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fx_revaluations" ADD CONSTRAINT "fx_revaluations_entry_id_journal_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fx_revaluations" ADD CONSTRAINT "fx_revaluations_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "fx_policies_version" ON "fx_policies" USING btree ("space_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "fx_revaluations_month" ON "fx_revaluations" USING btree ("space_id","month","currency");--> statement-breakpoint
CREATE UNIQUE INDEX "fx_revaluations_entry" ON "fx_revaluations" USING btree ("entry_id");--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_fx_whole" CHECK (("journal_entries"."transaction_currency" is null) = ("journal_entries"."fx_rate" is null) and ("journal_entries"."transaction_currency" is null) = ("journal_entries"."rate_source" is null));--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_fx_currency" CHECK ("journal_entries"."transaction_currency" is null or ("journal_entries"."transaction_currency" ~ '^[A-Z]{3}$' and "journal_entries"."transaction_currency" <> "journal_entries"."currency"));--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_fx_rate" CHECK ("journal_entries"."fx_rate" is null or "journal_entries"."fx_rate" ~ '^(0|[1-9][0-9]{0,6})([.][0-9]{1,6})?$');--> statement-breakpoint
ALTER TABLE "journal_entries" ADD CONSTRAINT "journal_entries_rate_source" CHECK ("journal_entries"."rate_source" is null or length(btrim("journal_entries"."rate_source")) > 0);--> statement-breakpoint
ALTER TABLE "journal_lines" ADD CONSTRAINT "journal_lines_foreign_not_negative" CHECK ("journal_lines"."foreign_amount_minor" is null or "journal_lines"."foreign_amount_minor" >= 0);--> statement-breakpoint
-- US-120: every business already in the books gets the exchange-difference account, at the first free code from 5870.
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, visibility, owner_user_id, currency, created_at)
SELECT s.id, (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_expense'),
       (SELECT c::text FROM generate_series(5870, 5899) c
         WHERE NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.code = c::text) ORDER BY c LIMIT 1),
       'expense', 'fx_differences', false, 'space', s.owner_user_id, s.functional_currency, now()
FROM spaces s
WHERE s.kind = 'business'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'fx_differences');
--> statement-breakpoint
-- FR-024: a line on an account held in another currency carries its foreign amount, and its entry names that
-- currency (with its rate and source, by the entry's own checks); a line in the functional currency carries none.
CREATE FUNCTION ufe_line_currency() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_account text;
  v_entry text;
  v_transaction text;
BEGIN
  SELECT a.currency INTO v_account FROM accounts a WHERE a.id = NEW.account_id;
  SELECT e.currency, e.transaction_currency INTO v_entry, v_transaction FROM journal_entries e WHERE e.id = NEW.entry_id;
  IF v_account IS DISTINCT FROM v_entry THEN
    IF NEW.foreign_amount_minor IS NULL OR v_transaction IS DISTINCT FROM v_account THEN
      RAISE EXCEPTION 'a line on an account in % needs its foreign amount and an entry in %', v_account, v_account USING ERRCODE = 'UF019';
    END IF;
  ELSIF NEW.foreign_amount_minor IS NOT NULL THEN
    RAISE EXCEPTION 'a line in the functional currency carries no foreign amount' USING ERRCODE = 'UF019';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER journal_lines_currency BEFORE INSERT ON journal_lines FOR EACH ROW EXECUTE FUNCTION ufe_line_currency();
--> statement-breakpoint
-- FR-277, FR-278: a policy version, what it names and each revaluation are history — never changed or removed.
CREATE TRIGGER fx_policies_immutable BEFORE UPDATE OR DELETE ON fx_policies FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
CREATE TRIGGER fx_policy_accounts_immutable BEFORE UPDATE OR DELETE ON fx_policy_accounts FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
CREATE TRIGGER fx_revaluations_immutable BEFORE UPDATE OR DELETE ON fx_revaluations FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
-- AC-27.5: a policy names only monetary balances held in another currency — money, receivables, payables,
-- loans. Stock, an asset in use, equity, income and expenses are never revalued, by any path.
CREATE FUNCTION ufe_fx_policy_account_monetary() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_ok boolean;
BEGIN
  SELECT a.space_id = NEW.space_id AND NOT a.is_group
         AND (a.money_kind IS NOT NULL OR a.template_key IN ('receivables', 'payables', 'loans'))
         AND a.currency <> s.functional_currency
    INTO v_ok
    FROM accounts a JOIN spaces s ON s.id = a.space_id
   WHERE a.id = NEW.account_id;
  IF v_ok IS NOT TRUE THEN
    RAISE EXCEPTION 'account % is not a monetary balance in another currency', NEW.account_id USING ERRCODE = 'UF020';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER fx_policy_accounts_monetary BEFORE INSERT ON fx_policy_accounts FOR EACH ROW EXECUTE FUNCTION ufe_fx_policy_account_monetary();
--> statement-breakpoint
SELECT ufe_audit_attach('fx_policies', '', 'space_id', 'id');
--> statement-breakpoint
SELECT ufe_audit_attach('fx_policy_accounts', '', 'space_id', 'policy_id');
--> statement-breakpoint
SELECT ufe_audit_attach('fx_revaluations', '', 'space_id', 'id');
