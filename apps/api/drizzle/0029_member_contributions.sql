CREATE TABLE "member_contribution_accounts" (
	"space_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "member_contribution_accounts_space_id_user_id_pk" PRIMARY KEY("space_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "member_contributions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"member_user_id" uuid NOT NULL,
	"to_account_id" uuid NOT NULL,
	"from_account_id" uuid,
	"amount_minor" bigint NOT NULL,
	"contributed_on" date NOT NULL,
	"note" text,
	"entry_id" uuid NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "member_contributions_amount_positive" CHECK ("member_contributions"."amount_minor" > 0)
);
--> statement-breakpoint
ALTER TABLE "member_contribution_accounts" ADD CONSTRAINT "member_contribution_accounts_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_contribution_accounts" ADD CONSTRAINT "member_contribution_accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_contribution_accounts" ADD CONSTRAINT "member_contribution_accounts_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_contributions" ADD CONSTRAINT "member_contributions_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_contributions" ADD CONSTRAINT "member_contributions_member_user_id_users_id_fk" FOREIGN KEY ("member_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_contributions" ADD CONSTRAINT "member_contributions_to_account_id_accounts_id_fk" FOREIGN KEY ("to_account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_contributions" ADD CONSTRAINT "member_contributions_from_account_id_accounts_id_fk" FOREIGN KEY ("from_account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_contributions" ADD CONSTRAINT "member_contributions_entry_id_journal_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_contributions" ADD CONSTRAINT "member_contributions_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "member_contribution_accounts_account_key" ON "member_contribution_accounts" USING btree ("account_id");--> statement-breakpoint
CREATE UNIQUE INDEX "member_contributions_idempotency_key" ON "member_contributions" USING btree ("space_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "member_contributions_member_idx" ON "member_contributions" USING btree ("space_id","member_user_id","contributed_on");
--> statement-breakpoint
-- Hand-written: contributions are history, and follow the visibility of their entries (US-033).
CREATE TRIGGER member_contributions_immutable BEFORE UPDATE OR DELETE ON member_contributions
  FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
ALTER TABLE "member_contributions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "member_contributions_read" ON "member_contributions" FOR SELECT TO ufe_app USING (ufe_entry_readable(entry_id));
--> statement-breakpoint
CREATE POLICY "member_contributions_insert" ON "member_contributions" FOR INSERT TO ufe_app WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY "member_contributions_update" ON "member_contributions" FOR UPDATE TO ufe_app USING (ufe_entry_readable(entry_id));
--> statement-breakpoint
CREATE POLICY "member_contributions_delete" ON "member_contributions" FOR DELETE TO ufe_app USING (ufe_entry_readable(entry_id));
