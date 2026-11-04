CREATE TABLE "income_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"source" text NOT NULL,
	"received_on" date NOT NULL,
	"reliability" text NOT NULL,
	"category_account_id" uuid NOT NULL,
	"deposit_account_id" uuid NOT NULL,
	"amount_minor" bigint NOT NULL,
	"note" text,
	"entry_id" uuid NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "income_records_source_present" CHECK (length(btrim("income_records"."source")) > 0),
	CONSTRAINT "income_records_reliability_received" CHECK ("income_records"."reliability" in ('received', 'non_recurring')),
	CONSTRAINT "income_records_amount_positive" CHECK ("income_records"."amount_minor" > 0)
);
--> statement-breakpoint
ALTER TABLE "income_records" ADD CONSTRAINT "income_records_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "income_records" ADD CONSTRAINT "income_records_category_account_id_accounts_id_fk" FOREIGN KEY ("category_account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "income_records" ADD CONSTRAINT "income_records_deposit_account_id_accounts_id_fk" FOREIGN KEY ("deposit_account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "income_records" ADD CONSTRAINT "income_records_entry_id_journal_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "income_records" ADD CONSTRAINT "income_records_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "income_records_idempotency_key" ON "income_records" USING btree ("space_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "income_records_entry" ON "income_records" USING btree ("entry_id");--> statement-breakpoint
CREATE INDEX "income_records_space_date_idx" ON "income_records" USING btree ("space_id","received_on");--> statement-breakpoint
-- Hand-written: an income record is history. A wrong one is corrected by reversing its entry.
CREATE TRIGGER income_records_immutable BEFORE UPDATE OR DELETE ON income_records
  FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
-- Hand-written: every existing personal chart gains "Trabajo independiente" (US-018).
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, visibility, created_at)
SELECT s.id,
       (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_income'),
       '4200', 'income', 'freelance_income', false, s.functional_currency, 'private', now()
FROM spaces s
WHERE s.kind = 'personal'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'freelance_income');
