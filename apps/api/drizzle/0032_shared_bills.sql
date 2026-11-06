CREATE TABLE "member_receivable_accounts" (
	"space_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "member_receivable_accounts_space_id_user_id_pk" PRIMARY KEY("space_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "obligation_shares" (
	"obligation_id" uuid NOT NULL,
	"member_user_id" uuid NOT NULL,
	"share_bps" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "obligation_shares_obligation_id_member_user_id_pk" PRIMARY KEY("obligation_id","member_user_id"),
	CONSTRAINT "obligation_shares_bps_range" CHECK ("obligation_shares"."share_bps" between 1 and 10000)
);
--> statement-breakpoint
CREATE TABLE "share_charges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"obligation_id" uuid NOT NULL,
	"due_on" date NOT NULL,
	"member_user_id" uuid NOT NULL,
	"amount_minor" bigint NOT NULL,
	"entry_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "share_charges_amount_positive" CHECK ("share_charges"."amount_minor" > 0)
);
--> statement-breakpoint
CREATE TABLE "share_settlements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"member_user_id" uuid NOT NULL,
	"to_account_id" uuid NOT NULL,
	"amount_minor" bigint NOT NULL,
	"settled_on" date NOT NULL,
	"entry_id" uuid NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "share_settlements_amount_positive" CHECK ("share_settlements"."amount_minor" > 0)
);
--> statement-breakpoint
ALTER TABLE "spaces" ADD COLUMN "shared_bill_window_days" integer DEFAULT 3 NOT NULL;--> statement-breakpoint
ALTER TABLE "member_receivable_accounts" ADD CONSTRAINT "member_receivable_accounts_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_receivable_accounts" ADD CONSTRAINT "member_receivable_accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_receivable_accounts" ADD CONSTRAINT "member_receivable_accounts_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "obligation_shares" ADD CONSTRAINT "obligation_shares_obligation_id_obligations_id_fk" FOREIGN KEY ("obligation_id") REFERENCES "public"."obligations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "obligation_shares" ADD CONSTRAINT "obligation_shares_member_user_id_users_id_fk" FOREIGN KEY ("member_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "share_charges" ADD CONSTRAINT "share_charges_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "share_charges" ADD CONSTRAINT "share_charges_obligation_id_obligations_id_fk" FOREIGN KEY ("obligation_id") REFERENCES "public"."obligations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "share_charges" ADD CONSTRAINT "share_charges_member_user_id_users_id_fk" FOREIGN KEY ("member_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "share_charges" ADD CONSTRAINT "share_charges_entry_id_journal_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "share_settlements" ADD CONSTRAINT "share_settlements_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "share_settlements" ADD CONSTRAINT "share_settlements_member_user_id_users_id_fk" FOREIGN KEY ("member_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "share_settlements" ADD CONSTRAINT "share_settlements_to_account_id_accounts_id_fk" FOREIGN KEY ("to_account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "share_settlements" ADD CONSTRAINT "share_settlements_entry_id_journal_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "share_settlements" ADD CONSTRAINT "share_settlements_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "member_receivable_accounts_account_key" ON "member_receivable_accounts" USING btree ("account_id");--> statement-breakpoint
CREATE UNIQUE INDEX "share_charges_instance_member" ON "share_charges" USING btree ("obligation_id","due_on","member_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "share_settlements_idempotency_key" ON "share_settlements" USING btree ("space_id","idempotency_key");--> statement-breakpoint
ALTER TABLE "spaces" ADD CONSTRAINT "spaces_shared_bill_window" CHECK ("spaces"."shared_bill_window_days" between 0 and 14);
--> statement-breakpoint
-- Hand-written: charges and settlements are history, and follow the visibility of their entries (US-033).
CREATE TRIGGER share_charges_immutable BEFORE UPDATE OR DELETE ON share_charges
  FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
CREATE TRIGGER share_settlements_immutable BEFORE UPDATE OR DELETE ON share_settlements
  FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
ALTER TABLE "share_charges" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "share_charges_read" ON "share_charges" FOR SELECT TO ufe_app USING (ufe_entry_readable(entry_id));
--> statement-breakpoint
CREATE POLICY "share_charges_insert" ON "share_charges" FOR INSERT TO ufe_app WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY "share_charges_update" ON "share_charges" FOR UPDATE TO ufe_app USING (ufe_entry_readable(entry_id));
--> statement-breakpoint
CREATE POLICY "share_charges_delete" ON "share_charges" FOR DELETE TO ufe_app USING (ufe_entry_readable(entry_id));
--> statement-breakpoint
ALTER TABLE "share_settlements" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "share_settlements_read" ON "share_settlements" FOR SELECT TO ufe_app USING (ufe_entry_readable(entry_id));
--> statement-breakpoint
CREATE POLICY "share_settlements_insert" ON "share_settlements" FOR INSERT TO ufe_app WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY "share_settlements_update" ON "share_settlements" FOR UPDATE TO ufe_app USING (ufe_entry_readable(entry_id));
--> statement-breakpoint
CREATE POLICY "share_settlements_delete" ON "share_settlements" FOR DELETE TO ufe_app USING (ufe_entry_readable(entry_id));
