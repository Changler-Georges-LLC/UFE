CREATE TABLE "payslip_deductions" (
	"payslip_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"type" text NOT NULL,
	"name" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	CONSTRAINT "payslip_deductions_payslip_id_line_no_pk" PRIMARY KEY("payslip_id","line_no"),
	CONSTRAINT "payslip_deductions_type_known" CHECK ("payslip_deductions"."type" in ('income_tax', 'health', 'pension', 'other')),
	CONSTRAINT "payslip_deductions_name_present" CHECK (length(btrim("payslip_deductions"."name")) > 0),
	CONSTRAINT "payslip_deductions_amount_positive" CHECK ("payslip_deductions"."amount_minor" > 0)
);
--> statement-breakpoint
CREATE TABLE "payslips" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"employer" text NOT NULL,
	"pay_date" date NOT NULL,
	"reliability" text DEFAULT 'received' NOT NULL,
	"category_account_id" uuid NOT NULL,
	"deposit_account_id" uuid NOT NULL,
	"gross_minor" bigint NOT NULL,
	"deductions_minor" bigint NOT NULL,
	"net_minor" bigint NOT NULL,
	"entry_id" uuid NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payslips_employer_present" CHECK (length(btrim("payslips"."employer")) > 0),
	CONSTRAINT "payslips_reliability_known" CHECK ("payslips"."reliability" in ('received', 'expected', 'non_recurring')),
	CONSTRAINT "payslips_gross_positive" CHECK ("payslips"."gross_minor" > 0),
	CONSTRAINT "payslips_deductions_not_negative" CHECK ("payslips"."deductions_minor" >= 0),
	CONSTRAINT "payslips_net_positive" CHECK ("payslips"."net_minor" > 0),
	CONSTRAINT "payslips_net_is_gross_less_deductions" CHECK ("payslips"."net_minor" = "payslips"."gross_minor" - "payslips"."deductions_minor")
);
--> statement-breakpoint
ALTER TABLE "payslip_deductions" ADD CONSTRAINT "payslip_deductions_payslip_id_payslips_id_fk" FOREIGN KEY ("payslip_id") REFERENCES "public"."payslips"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payslips" ADD CONSTRAINT "payslips_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payslips" ADD CONSTRAINT "payslips_category_account_id_accounts_id_fk" FOREIGN KEY ("category_account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payslips" ADD CONSTRAINT "payslips_deposit_account_id_accounts_id_fk" FOREIGN KEY ("deposit_account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payslips" ADD CONSTRAINT "payslips_entry_id_journal_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payslips" ADD CONSTRAINT "payslips_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "payslips_idempotency_key" ON "payslips" USING btree ("space_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "payslips_entry" ON "payslips" USING btree ("entry_id");--> statement-breakpoint
CREATE INDEX "payslips_space_date_idx" ON "payslips" USING btree ("space_id","pay_date");--> statement-breakpoint
-- Hand-written: a payslip is history. A wrong one is corrected by reversing its entry, never edited.
CREATE TRIGGER payslips_immutable BEFORE UPDATE OR DELETE ON payslips
  FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
CREATE TRIGGER payslip_deductions_immutable BEFORE UPDATE OR DELETE ON payslip_deductions
  FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
-- Hand-written: FR-038. The deduction lines sum to the payslip's deductions, checked at commit.
CREATE FUNCTION ufe_assert_payslip_adds_up(p_payslip_id uuid) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_stated bigint;
  v_lines numeric;
BEGIN
  SELECT deductions_minor INTO v_stated FROM payslips WHERE id = p_payslip_id;
  SELECT coalesce(sum(amount_minor), 0) INTO v_lines FROM payslip_deductions WHERE payslip_id = p_payslip_id;
  IF v_stated IS NULL OR v_lines <> v_stated THEN
    RAISE EXCEPTION 'payslip % deductions % do not match their lines %', p_payslip_id, v_stated, v_lines
      USING ERRCODE = 'UF008';
  END IF;
END $$;
--> statement-breakpoint
CREATE FUNCTION ufe_check_payslip_from_payslip() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM ufe_assert_payslip_adds_up(NEW.id);
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE FUNCTION ufe_check_payslip_from_deduction() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM ufe_assert_payslip_adds_up(NEW.payslip_id);
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER payslips_add_up
  AFTER INSERT ON payslips DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION ufe_check_payslip_from_payslip();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER payslip_deductions_add_up
  AFTER INSERT ON payslip_deductions DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION ufe_check_payslip_from_deduction();
--> statement-breakpoint
-- Hand-written: every existing personal chart gains the four deduction accounts (FR-039).
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, visibility, created_at)
SELECT s.id,
       (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_expense'),
       d.code, 'expense', d.key, false, s.functional_currency, 'private', now()
FROM spaces s
CROSS JOIN (VALUES ('income_tax', '5810'), ('health_contribution', '5820'),
                   ('pension_contribution', '5830'), ('other_deductions', '5890')) AS d(key, code)
WHERE s.kind = 'personal'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = d.key);
