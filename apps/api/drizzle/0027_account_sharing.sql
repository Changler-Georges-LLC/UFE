CREATE TABLE "account_shares" (
	"account_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"shared_by_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "account_shares_account_id_user_id_pk" PRIMARY KEY("account_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "account_shares" ADD CONSTRAINT "account_shares_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_shares" ADD CONSTRAINT "account_shares_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_shares" ADD CONSTRAINT "account_shares_shared_by_user_id_users_id_fk" FOREIGN KEY ("shared_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "account_shares_user_idx" ON "account_shares" USING btree ("user_id");--> statement-breakpoint
-- Hand-written. US-034 / FR-070: an account is readable when it is household-wide, the asker's own, or
-- shared with the asker by name. Never null, for the same reason as before.
CREATE FUNCTION ufe_account_readable(visibility text, owner uuid, account uuid) RETURNS boolean
  LANGUAGE sql STABLE
  AS $$
    SELECT visibility = 'space'
      OR coalesce(owner = ufe_current_user(), false)
      OR (visibility = 'selected' AND EXISTS (SELECT 1 FROM account_shares s WHERE s.account_id = account AND s.user_id = ufe_current_user()))
  $$;
--> statement-breakpoint
DROP POLICY "accounts_read" ON "accounts";
--> statement-breakpoint
DROP POLICY "accounts_update" ON "accounts";
--> statement-breakpoint
DROP POLICY "accounts_delete" ON "accounts";
--> statement-breakpoint
CREATE POLICY "accounts_read" ON "accounts" FOR SELECT TO ufe_app USING (ufe_account_readable(visibility, owner_user_id, id));
--> statement-breakpoint
CREATE POLICY "accounts_update" ON "accounts" FOR UPDATE TO ufe_app USING (ufe_account_readable(visibility, owner_user_id, id));
--> statement-breakpoint
CREATE POLICY "accounts_delete" ON "accounts" FOR DELETE TO ufe_app USING (ufe_account_readable(visibility, owner_user_id, id));
--> statement-breakpoint
CREATE OR REPLACE FUNCTION ufe_entry_readable(entry uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT NOT EXISTS (
      SELECT 1 FROM journal_lines l JOIN accounts a ON a.id = l.account_id
      WHERE l.entry_id = entry AND NOT ufe_account_readable(a.visibility, a.owner_user_id, a.id)
    )
  $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION ufe_account_id_readable(account uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT account IS NULL OR EXISTS (SELECT 1 FROM accounts a WHERE a.id = account AND ufe_account_readable(a.visibility, a.owner_user_id, a.id)) $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION ufe_hidden_account(account uuid, space uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT EXISTS (SELECT 1 FROM accounts a WHERE a.id = account AND a.space_id = space AND NOT ufe_account_readable(a.visibility, a.owner_user_id, a.id)) $$;
--> statement-breakpoint
DROP FUNCTION ufe_account_readable(text, uuid);
--> statement-breakpoint
-- Who shares what with whom is itself private: a share is seen by the member it names and by the
-- account's owner.
ALTER TABLE "account_shares" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "account_shares_read" ON "account_shares" FOR SELECT TO ufe_app
  USING (user_id = ufe_current_user() OR EXISTS (SELECT 1 FROM accounts a WHERE a.id = account_id AND a.owner_user_id = ufe_current_user()));
--> statement-breakpoint
CREATE POLICY "account_shares_insert" ON "account_shares" FOR INSERT TO ufe_app
  WITH CHECK (EXISTS (SELECT 1 FROM accounts a WHERE a.id = account_id AND a.owner_user_id = ufe_current_user()));
--> statement-breakpoint
CREATE POLICY "account_shares_delete" ON "account_shares" FOR DELETE TO ufe_app
  USING (EXISTS (SELECT 1 FROM accounts a WHERE a.id = account_id AND a.owner_user_id = ufe_current_user()));
