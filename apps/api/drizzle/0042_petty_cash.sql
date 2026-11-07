CREATE TABLE "petty_cash_funds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"float_minor" bigint NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "petty_cash_funds_float_positive" CHECK ("petty_cash_funds"."float_minor" > 0)
);
--> statement-breakpoint
CREATE TABLE "petty_cash_movements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"fund_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"moved_on" date NOT NULL,
	"amount_minor" bigint NOT NULL,
	"counter_account_id" uuid NOT NULL,
	"description" text,
	"idempotency_key" text NOT NULL,
	"request_hash" text NOT NULL,
	"entry_id" uuid NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "petty_cash_movements_kind_known" CHECK ("petty_cash_movements"."kind" in ('float', 'disbursement', 'top_up')),
	CONSTRAINT "petty_cash_movements_amount_positive" CHECK ("petty_cash_movements"."amount_minor" > 0),
	CONSTRAINT "petty_cash_movements_disbursement_described" CHECK ("petty_cash_movements"."kind" <> 'disbursement' or length(btrim(coalesce("petty_cash_movements"."description", ''))) > 0)
);
--> statement-breakpoint
ALTER TABLE "petty_cash_funds" ADD CONSTRAINT "petty_cash_funds_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "petty_cash_funds" ADD CONSTRAINT "petty_cash_funds_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "petty_cash_funds" ADD CONSTRAINT "petty_cash_funds_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "petty_cash_movements" ADD CONSTRAINT "petty_cash_movements_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "petty_cash_movements" ADD CONSTRAINT "petty_cash_movements_fund_id_petty_cash_funds_id_fk" FOREIGN KEY ("fund_id") REFERENCES "public"."petty_cash_funds"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "petty_cash_movements" ADD CONSTRAINT "petty_cash_movements_counter_account_id_accounts_id_fk" FOREIGN KEY ("counter_account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "petty_cash_movements" ADD CONSTRAINT "petty_cash_movements_entry_id_journal_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "petty_cash_movements" ADD CONSTRAINT "petty_cash_movements_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "petty_cash_funds_account_key" ON "petty_cash_funds" USING btree ("account_id");--> statement-breakpoint
CREATE UNIQUE INDEX "petty_cash_funds_idempotency_key" ON "petty_cash_funds" USING btree ("space_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "petty_cash_movements_fund_idx" ON "petty_cash_movements" USING btree ("fund_id","moved_on");--> statement-breakpoint
CREATE UNIQUE INDEX "petty_cash_movements_idempotency_key" ON "petty_cash_movements" USING btree ("space_id","idempotency_key");--> statement-breakpoint
-- Hand-written: a petty-cash movement is history, and follows its entry's visibility (US-033).
CREATE TRIGGER petty_cash_movements_immutable BEFORE UPDATE OR DELETE ON petty_cash_movements
  FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
ALTER TABLE "petty_cash_movements" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "petty_cash_movements_read" ON "petty_cash_movements" FOR SELECT TO ufe_app USING (ufe_entry_readable(entry_id));
--> statement-breakpoint
CREATE POLICY "petty_cash_movements_insert" ON "petty_cash_movements" FOR INSERT TO ufe_app WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY "petty_cash_movements_update" ON "petty_cash_movements" FOR UPDATE TO ufe_app USING (ufe_entry_readable(entry_id));
--> statement-breakpoint
CREATE POLICY "petty_cash_movements_delete" ON "petty_cash_movements" FOR DELETE TO ufe_app USING (ufe_entry_readable(entry_id));
