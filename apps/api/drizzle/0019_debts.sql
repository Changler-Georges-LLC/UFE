CREATE TABLE "debt_repayments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"debt_id" uuid NOT NULL,
	"paid_on" date NOT NULL,
	"payment_account_id" uuid NOT NULL,
	"total_minor" bigint NOT NULL,
	"principal_minor" bigint NOT NULL,
	"interest_minor" bigint NOT NULL,
	"fee_minor" bigint NOT NULL,
	"entry_id" uuid NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "debt_repayments_parts_not_negative" CHECK ("debt_repayments"."principal_minor" >= 0 and "debt_repayments"."interest_minor" >= 0 and "debt_repayments"."fee_minor" >= 0),
	CONSTRAINT "debt_repayments_total_positive" CHECK ("debt_repayments"."total_minor" > 0),
	CONSTRAINT "debt_repayments_parts_sum" CHECK ("debt_repayments"."total_minor" = "debt_repayments"."principal_minor" + "debt_repayments"."interest_minor" + "debt_repayments"."fee_minor")
);
--> statement-breakpoint
CREATE TABLE "debts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"lender" text NOT NULL,
	"liability_account_id" uuid NOT NULL,
	"principal_minor" bigint NOT NULL,
	"annual_rate_bps" integer NOT NULL,
	"fees_minor" bigint DEFAULT 0 NOT NULL,
	"term_months" integer,
	"minimum_payment_minor" bigint,
	"payment_day" integer,
	"starts_on" date NOT NULL,
	"note" text,
	"actor_user_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "debts_lender_present" CHECK (length(btrim("debts"."lender")) > 0),
	CONSTRAINT "debts_principal_positive" CHECK ("debts"."principal_minor" > 0),
	CONSTRAINT "debts_rate_range" CHECK ("debts"."annual_rate_bps" between 0 and 100000),
	CONSTRAINT "debts_fees_not_negative" CHECK ("debts"."fees_minor" >= 0),
	CONSTRAINT "debts_term_positive" CHECK ("debts"."term_months" is null or "debts"."term_months" between 1 and 600),
	CONSTRAINT "debts_minimum_positive" CHECK ("debts"."minimum_payment_minor" is null or "debts"."minimum_payment_minor" > 0),
	CONSTRAINT "debts_payment_day" CHECK ("debts"."payment_day" is null or "debts"."payment_day" between 1 and 31),
	CONSTRAINT "debts_minimum_iff_day" CHECK (("debts"."minimum_payment_minor" is null) = ("debts"."payment_day" is null))
);
--> statement-breakpoint
ALTER TABLE "obligation_instances" DROP CONSTRAINT "obligation_instances_paid_shape";--> statement-breakpoint
ALTER TABLE "obligation_instances" ADD COLUMN "repayment_id" uuid;--> statement-breakpoint
ALTER TABLE "obligations" ADD COLUMN "debt_id" uuid;--> statement-breakpoint
ALTER TABLE "debt_repayments" ADD CONSTRAINT "debt_repayments_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "debt_repayments" ADD CONSTRAINT "debt_repayments_debt_id_debts_id_fk" FOREIGN KEY ("debt_id") REFERENCES "public"."debts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "debt_repayments" ADD CONSTRAINT "debt_repayments_payment_account_id_accounts_id_fk" FOREIGN KEY ("payment_account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "debt_repayments" ADD CONSTRAINT "debt_repayments_entry_id_journal_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "debt_repayments" ADD CONSTRAINT "debt_repayments_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "debts" ADD CONSTRAINT "debts_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "debts" ADD CONSTRAINT "debts_liability_account_id_accounts_id_fk" FOREIGN KEY ("liability_account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "debts" ADD CONSTRAINT "debts_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "debt_repayments_idempotency_key" ON "debt_repayments" USING btree ("space_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "debt_repayments_entry" ON "debt_repayments" USING btree ("entry_id");--> statement-breakpoint
CREATE INDEX "debt_repayments_debt_idx" ON "debt_repayments" USING btree ("debt_id","paid_on");--> statement-breakpoint
CREATE UNIQUE INDEX "debts_idempotency_key" ON "debts" USING btree ("space_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "debts_liability_account" ON "debts" USING btree ("liability_account_id");--> statement-breakpoint
ALTER TABLE "obligation_instances" ADD CONSTRAINT "obligation_instances_repayment_id_debt_repayments_id_fk" FOREIGN KEY ("repayment_id") REFERENCES "public"."debt_repayments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "obligations" ADD CONSTRAINT "obligations_debt_id_debts_id_fk" FOREIGN KEY ("debt_id") REFERENCES "public"."debts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "obligation_instances_repayment" ON "obligation_instances" USING btree ("repayment_id");--> statement-breakpoint
ALTER TABLE "obligation_instances" ADD CONSTRAINT "obligation_instances_paid_shape" CHECK (("obligation_instances"."state" = 'paid') = ("obligation_instances"."provenance" is not null and "obligation_instances"."paid_on" is not null)
          and ("obligation_instances"."provenance" is distinct from 'ledger' or (("obligation_instances"."spend_id" is not null) <> ("obligation_instances"."repayment_id" is not null)))
          and ("obligation_instances"."provenance" is distinct from 'user_reported' or ("obligation_instances"."spend_id" is null and "obligation_instances"."repayment_id" is null)));--> statement-breakpoint
ALTER TABLE "obligations" ADD CONSTRAINT "obligations_instalment_iff_debt" CHECK (("obligations"."kind" = 'instalment_plan') = ("obligations"."debt_id" is not null));--> statement-breakpoint
-- Hand-written: a repayment is history; a wrong one is corrected by reversing its entry.
CREATE TRIGGER debt_repayments_immutable BEFORE UPDATE OR DELETE ON debt_repayments
  FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
-- Hand-written: every existing chart gains "interest and loan charges" (US-024).
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, visibility, created_at)
SELECT s.id,
       (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_expense'),
       '5850', 'expense', 'interest_expense', false, s.functional_currency,
       CASE WHEN s.kind = 'personal' THEN 'private' ELSE 'space' END, now()
FROM spaces s
WHERE NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'interest_expense');
