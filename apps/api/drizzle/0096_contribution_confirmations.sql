CREATE TABLE "contribution_confirmations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"contribution_id" uuid NOT NULL,
	"reference" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	"confirmed_on" date NOT NULL,
	"outcome" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "contribution_confirmations_outcome" CHECK ("contribution_confirmations"."outcome" in ('confirmed', 'conflict')),
	CONSTRAINT "contribution_confirmations_amount" CHECK ("contribution_confirmations"."amount_minor" >= 0),
	CONSTRAINT "contribution_confirmations_reference" CHECK (length(btrim("contribution_confirmations"."reference")) between 1 and 80)
);
--> statement-breakpoint
CREATE TABLE "payroll_contributions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"period" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	"paid_on" date NOT NULL,
	"account_id" uuid NOT NULL,
	"entry_id" uuid NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "payroll_contributions_period" CHECK ("payroll_contributions"."period" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
	CONSTRAINT "payroll_contributions_positive" CHECK ("payroll_contributions"."amount_minor" > 0)
);
--> statement-breakpoint
ALTER TABLE "contribution_confirmations" ADD CONSTRAINT "contribution_confirmations_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contribution_confirmations" ADD CONSTRAINT "contribution_confirmations_contribution_id_payroll_contributions_id_fk" FOREIGN KEY ("contribution_id") REFERENCES "public"."payroll_contributions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contribution_confirmations" ADD CONSTRAINT "contribution_confirmations_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_contributions" ADD CONSTRAINT "payroll_contributions_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_contributions" ADD CONSTRAINT "payroll_contributions_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_contributions" ADD CONSTRAINT "payroll_contributions_entry_id_journal_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_contributions" ADD CONSTRAINT "payroll_contributions_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "contribution_confirmations_once" ON "contribution_confirmations" USING btree ("contribution_id") WHERE "contribution_confirmations"."outcome" = 'confirmed';--> statement-breakpoint
CREATE UNIQUE INDEX "contribution_confirmations_idempotency" ON "contribution_confirmations" USING btree ("space_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "payroll_contributions_once" ON "payroll_contributions" USING btree ("space_id","period");--> statement-breakpoint
-- Hand-written: US-100 — a payment and its confirmations are records, kept as made.
CREATE TRIGGER payroll_contributions_immutable BEFORE UPDATE OR DELETE ON payroll_contributions FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
CREATE TRIGGER contribution_confirmations_immutable BEFORE UPDATE OR DELETE ON contribution_confirmations FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
SELECT ufe_audit_attach('payroll_contributions', '', 'space_id', 'id');
--> statement-breakpoint
SELECT ufe_audit_attach('contribution_confirmations', '', 'space_id', 'id');
