CREATE TABLE "member_advances" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"member_user_id" uuid NOT NULL,
	"category_account_id" uuid NOT NULL,
	"description" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	"paid_on" date NOT NULL,
	"entry_id" uuid NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "member_advances_amount_positive" CHECK ("member_advances"."amount_minor" > 0),
	CONSTRAINT "member_advances_description_present" CHECK (length(btrim("member_advances"."description")) > 0)
);
--> statement-breakpoint
CREATE TABLE "member_payable_accounts" (
	"space_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "member_payable_accounts_space_id_user_id_pk" PRIMARY KEY("space_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "member_reimbursements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"member_user_id" uuid NOT NULL,
	"from_account_id" uuid NOT NULL,
	"amount_minor" bigint NOT NULL,
	"settled_on" date NOT NULL,
	"entry_id" uuid NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "member_reimbursements_amount_positive" CHECK ("member_reimbursements"."amount_minor" > 0)
);
--> statement-breakpoint
ALTER TABLE "member_advances" ADD CONSTRAINT "member_advances_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_advances" ADD CONSTRAINT "member_advances_member_user_id_users_id_fk" FOREIGN KEY ("member_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_advances" ADD CONSTRAINT "member_advances_category_account_id_accounts_id_fk" FOREIGN KEY ("category_account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_advances" ADD CONSTRAINT "member_advances_entry_id_journal_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_advances" ADD CONSTRAINT "member_advances_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_payable_accounts" ADD CONSTRAINT "member_payable_accounts_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_payable_accounts" ADD CONSTRAINT "member_payable_accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_payable_accounts" ADD CONSTRAINT "member_payable_accounts_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_reimbursements" ADD CONSTRAINT "member_reimbursements_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_reimbursements" ADD CONSTRAINT "member_reimbursements_member_user_id_users_id_fk" FOREIGN KEY ("member_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_reimbursements" ADD CONSTRAINT "member_reimbursements_from_account_id_accounts_id_fk" FOREIGN KEY ("from_account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_reimbursements" ADD CONSTRAINT "member_reimbursements_entry_id_journal_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_reimbursements" ADD CONSTRAINT "member_reimbursements_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "member_advances_idempotency_key" ON "member_advances" USING btree ("space_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "member_advances_member_idx" ON "member_advances" USING btree ("space_id","member_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "member_payable_accounts_account_key" ON "member_payable_accounts" USING btree ("account_id");--> statement-breakpoint
CREATE UNIQUE INDEX "member_reimbursements_idempotency_key" ON "member_reimbursements" USING btree ("space_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "member_reimbursements_member_idx" ON "member_reimbursements" USING btree ("space_id","member_user_id");
--> statement-breakpoint
-- Hand-written: advances and reimbursements are history, and follow the visibility of their entries (US-033).
CREATE TRIGGER member_advances_immutable BEFORE UPDATE OR DELETE ON member_advances
  FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
CREATE TRIGGER member_reimbursements_immutable BEFORE UPDATE OR DELETE ON member_reimbursements
  FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
ALTER TABLE "member_advances" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "member_advances_read" ON "member_advances" FOR SELECT TO ufe_app USING (ufe_entry_readable(entry_id));
--> statement-breakpoint
CREATE POLICY "member_advances_insert" ON "member_advances" FOR INSERT TO ufe_app WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY "member_advances_update" ON "member_advances" FOR UPDATE TO ufe_app USING (ufe_entry_readable(entry_id));
--> statement-breakpoint
CREATE POLICY "member_advances_delete" ON "member_advances" FOR DELETE TO ufe_app USING (ufe_entry_readable(entry_id));
--> statement-breakpoint
ALTER TABLE "member_reimbursements" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "member_reimbursements_read" ON "member_reimbursements" FOR SELECT TO ufe_app USING (ufe_entry_readable(entry_id));
--> statement-breakpoint
CREATE POLICY "member_reimbursements_insert" ON "member_reimbursements" FOR INSERT TO ufe_app WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY "member_reimbursements_update" ON "member_reimbursements" FOR UPDATE TO ufe_app USING (ufe_entry_readable(entry_id));
--> statement-breakpoint
CREATE POLICY "member_reimbursements_delete" ON "member_reimbursements" FOR DELETE TO ufe_app USING (ufe_entry_readable(entry_id));
