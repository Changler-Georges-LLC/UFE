ALTER TABLE "accounts" ADD COLUMN "owner_user_id" uuid;
--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
-- Hand-written from here. Existing restricted accounts and money accounts belong to their space's owner.
UPDATE "accounts" a SET "owner_user_id" = s."owner_user_id"
  FROM "spaces" s
  WHERE s."id" = a."space_id" AND (a."visibility" <> 'space' OR a."money_kind" IS NOT NULL);
--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_restricted_has_owner" CHECK ("accounts"."visibility" = 'space' or "accounts"."owner_user_id" is not null);
--> statement-breakpoint
CREATE INDEX "accounts_restricted_idx" ON "accounts" USING btree ("id") WHERE "visibility" <> 'space';
--> statement-breakpoint
-- US-033 / FR-071: the API runs as ufe_app, a role row-level security applies to. The table owner (migrations,
-- the SECURITY DEFINER functions below) is not bound by it.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ufe_app') THEN
    CREATE ROLE ufe_app NOLOGIN;
  END IF;
  EXECUTE format('GRANT ufe_app TO %I', current_user);
END
$$;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO ufe_app;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ufe_app;
--> statement-breakpoint
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ufe_app;
--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ufe_app;
--> statement-breakpoint
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO ufe_app;
--> statement-breakpoint
-- Who is asking: set per request by the API; empty for the household itself and for system work.
CREATE FUNCTION ufe_current_user() RETURNS uuid
  LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;
--> statement-breakpoint
-- FR-070/071: a household-wide account is readable by every member the role allows; a private (or not yet
-- shared) account by its owner alone. Never null: with nobody asking (the household's own view) the
-- comparison is false, not unknown — an unknown here would let NOT EXISTS checks pass.
CREATE FUNCTION ufe_account_readable(visibility text, owner uuid) RETURNS boolean
  LANGUAGE sql STABLE
  AS $$ SELECT visibility = 'space' OR coalesce(owner = ufe_current_user(), false) $$;
--> statement-breakpoint
-- An entry that touches an account the asker cannot read is unreadable as a whole: its other lines (a
-- category, a household account) would otherwise show what moved in the private one.
CREATE FUNCTION ufe_entry_readable(entry uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$
    SELECT NOT EXISTS (
      SELECT 1 FROM journal_lines l JOIN accounts a ON a.id = l.account_id
      WHERE l.entry_id = entry AND NOT ufe_account_readable(a.visibility, a.owner_user_id)
    )
  $$;
--> statement-breakpoint
CREATE FUNCTION ufe_account_id_readable(account uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT account IS NULL OR EXISTS (SELECT 1 FROM accounts a WHERE a.id = account AND ufe_account_readable(a.visibility, a.owner_user_id)) $$;
--> statement-breakpoint
-- Policies. Writes are checked by the API's role matrix; reads, updates and deletes see only what is readable.
--> statement-breakpoint
ALTER TABLE "accounts" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "accounts_read" ON "accounts" FOR SELECT TO ufe_app USING (ufe_account_readable(visibility, owner_user_id));
--> statement-breakpoint
CREATE POLICY "accounts_insert" ON "accounts" FOR INSERT TO ufe_app WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY "accounts_update" ON "accounts" FOR UPDATE TO ufe_app USING (ufe_account_readable(visibility, owner_user_id));
--> statement-breakpoint
CREATE POLICY "accounts_delete" ON "accounts" FOR DELETE TO ufe_app USING (ufe_account_readable(visibility, owner_user_id));
--> statement-breakpoint
ALTER TABLE "journal_entries" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "journal_entries_read" ON "journal_entries" FOR SELECT TO ufe_app USING (ufe_entry_readable(id));
--> statement-breakpoint
CREATE POLICY "journal_entries_insert" ON "journal_entries" FOR INSERT TO ufe_app WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY "journal_entries_update" ON "journal_entries" FOR UPDATE TO ufe_app USING (ufe_entry_readable(id));
--> statement-breakpoint
CREATE POLICY "journal_entries_delete" ON "journal_entries" FOR DELETE TO ufe_app USING (ufe_entry_readable(id));
--> statement-breakpoint
ALTER TABLE "journal_lines" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "journal_lines_read" ON "journal_lines" FOR SELECT TO ufe_app USING (ufe_entry_readable(entry_id));
--> statement-breakpoint
CREATE POLICY "journal_lines_insert" ON "journal_lines" FOR INSERT TO ufe_app WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY "journal_lines_update" ON "journal_lines" FOR UPDATE TO ufe_app USING (ufe_entry_readable(entry_id));
--> statement-breakpoint
CREATE POLICY "journal_lines_delete" ON "journal_lines" FOR DELETE TO ufe_app USING (ufe_entry_readable(entry_id));
--> statement-breakpoint
ALTER TABLE "cash_counts" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "cash_counts_read" ON "cash_counts" FOR SELECT TO ufe_app USING (entry_id IS NULL OR ufe_entry_readable(entry_id));
--> statement-breakpoint
CREATE POLICY "cash_counts_insert" ON "cash_counts" FOR INSERT TO ufe_app WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY "cash_counts_update" ON "cash_counts" FOR UPDATE TO ufe_app USING (entry_id IS NULL OR ufe_entry_readable(entry_id));
--> statement-breakpoint
CREATE POLICY "cash_counts_delete" ON "cash_counts" FOR DELETE TO ufe_app USING (entry_id IS NULL OR ufe_entry_readable(entry_id));
--> statement-breakpoint
ALTER TABLE "payslips" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "payslips_read" ON "payslips" FOR SELECT TO ufe_app USING (entry_id IS NULL OR ufe_entry_readable(entry_id));
--> statement-breakpoint
CREATE POLICY "payslips_insert" ON "payslips" FOR INSERT TO ufe_app WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY "payslips_update" ON "payslips" FOR UPDATE TO ufe_app USING (entry_id IS NULL OR ufe_entry_readable(entry_id));
--> statement-breakpoint
CREATE POLICY "payslips_delete" ON "payslips" FOR DELETE TO ufe_app USING (entry_id IS NULL OR ufe_entry_readable(entry_id));
--> statement-breakpoint
ALTER TABLE "income_records" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "income_records_read" ON "income_records" FOR SELECT TO ufe_app USING (entry_id IS NULL OR ufe_entry_readable(entry_id));
--> statement-breakpoint
CREATE POLICY "income_records_insert" ON "income_records" FOR INSERT TO ufe_app WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY "income_records_update" ON "income_records" FOR UPDATE TO ufe_app USING (entry_id IS NULL OR ufe_entry_readable(entry_id));
--> statement-breakpoint
CREATE POLICY "income_records_delete" ON "income_records" FOR DELETE TO ufe_app USING (entry_id IS NULL OR ufe_entry_readable(entry_id));
--> statement-breakpoint
ALTER TABLE "spends" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "spends_read" ON "spends" FOR SELECT TO ufe_app USING (entry_id IS NULL OR ufe_entry_readable(entry_id));
--> statement-breakpoint
CREATE POLICY "spends_insert" ON "spends" FOR INSERT TO ufe_app WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY "spends_update" ON "spends" FOR UPDATE TO ufe_app USING (entry_id IS NULL OR ufe_entry_readable(entry_id));
--> statement-breakpoint
CREATE POLICY "spends_delete" ON "spends" FOR DELETE TO ufe_app USING (entry_id IS NULL OR ufe_entry_readable(entry_id));
--> statement-breakpoint
ALTER TABLE "refunds" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "refunds_read" ON "refunds" FOR SELECT TO ufe_app USING (entry_id IS NULL OR ufe_entry_readable(entry_id));
--> statement-breakpoint
CREATE POLICY "refunds_insert" ON "refunds" FOR INSERT TO ufe_app WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY "refunds_update" ON "refunds" FOR UPDATE TO ufe_app USING (entry_id IS NULL OR ufe_entry_readable(entry_id));
--> statement-breakpoint
CREATE POLICY "refunds_delete" ON "refunds" FOR DELETE TO ufe_app USING (entry_id IS NULL OR ufe_entry_readable(entry_id));
--> statement-breakpoint
ALTER TABLE "debt_repayments" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "debt_repayments_read" ON "debt_repayments" FOR SELECT TO ufe_app USING (entry_id IS NULL OR ufe_entry_readable(entry_id));
--> statement-breakpoint
CREATE POLICY "debt_repayments_insert" ON "debt_repayments" FOR INSERT TO ufe_app WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY "debt_repayments_update" ON "debt_repayments" FOR UPDATE TO ufe_app USING (entry_id IS NULL OR ufe_entry_readable(entry_id));
--> statement-breakpoint
CREATE POLICY "debt_repayments_delete" ON "debt_repayments" FOR DELETE TO ufe_app USING (entry_id IS NULL OR ufe_entry_readable(entry_id));
--> statement-breakpoint
ALTER TABLE "informal_settlements" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "informal_settlements_read" ON "informal_settlements" FOR SELECT TO ufe_app USING (entry_id IS NULL OR ufe_entry_readable(entry_id));
--> statement-breakpoint
CREATE POLICY "informal_settlements_insert" ON "informal_settlements" FOR INSERT TO ufe_app WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY "informal_settlements_update" ON "informal_settlements" FOR UPDATE TO ufe_app USING (entry_id IS NULL OR ufe_entry_readable(entry_id));
--> statement-breakpoint
CREATE POLICY "informal_settlements_delete" ON "informal_settlements" FOR DELETE TO ufe_app USING (entry_id IS NULL OR ufe_entry_readable(entry_id));
--> statement-breakpoint
ALTER TABLE "holds" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "holds_read" ON "holds" FOR SELECT TO ufe_app USING (ufe_account_id_readable(account_id));
--> statement-breakpoint
CREATE POLICY "holds_insert" ON "holds" FOR INSERT TO ufe_app WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY "holds_update" ON "holds" FOR UPDATE TO ufe_app USING (ufe_account_id_readable(account_id));
--> statement-breakpoint
CREATE POLICY "holds_delete" ON "holds" FOR DELETE TO ufe_app USING (ufe_account_id_readable(account_id));
--> statement-breakpoint
ALTER TABLE "debts" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "debts_read" ON "debts" FOR SELECT TO ufe_app USING (ufe_account_id_readable(liability_account_id));
--> statement-breakpoint
CREATE POLICY "debts_insert" ON "debts" FOR INSERT TO ufe_app WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY "debts_update" ON "debts" FOR UPDATE TO ufe_app USING (ufe_account_id_readable(liability_account_id));
--> statement-breakpoint
CREATE POLICY "debts_delete" ON "debts" FOR DELETE TO ufe_app USING (ufe_account_id_readable(liability_account_id));
--> statement-breakpoint
ALTER TABLE "informal_agreements" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "informal_agreements_read" ON "informal_agreements" FOR SELECT TO ufe_app USING (ufe_account_id_readable(account_id));
--> statement-breakpoint
CREATE POLICY "informal_agreements_insert" ON "informal_agreements" FOR INSERT TO ufe_app WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY "informal_agreements_update" ON "informal_agreements" FOR UPDATE TO ufe_app USING (ufe_account_id_readable(account_id));
--> statement-breakpoint
CREATE POLICY "informal_agreements_delete" ON "informal_agreements" FOR DELETE TO ufe_app USING (ufe_account_id_readable(account_id));
--> statement-breakpoint
ALTER TABLE "goals" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "goals_read" ON "goals" FOR SELECT TO ufe_app USING (ufe_account_id_readable(linked_account_id));
--> statement-breakpoint
CREATE POLICY "goals_insert" ON "goals" FOR INSERT TO ufe_app WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY "goals_update" ON "goals" FOR UPDATE TO ufe_app USING (ufe_account_id_readable(linked_account_id));
--> statement-breakpoint
CREATE POLICY "goals_delete" ON "goals" FOR DELETE TO ufe_app USING (ufe_account_id_readable(linked_account_id));
--> statement-breakpoint
ALTER TABLE "payslip_deductions" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "payslip_deductions_read" ON "payslip_deductions" FOR SELECT TO ufe_app USING (EXISTS (SELECT 1 FROM "payslips" p WHERE p.id = "payslip_deductions".payslip_id));
--> statement-breakpoint
CREATE POLICY "payslip_deductions_insert" ON "payslip_deductions" FOR INSERT TO ufe_app WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY "payslip_deductions_update" ON "payslip_deductions" FOR UPDATE TO ufe_app USING (EXISTS (SELECT 1 FROM "payslips" p WHERE p.id = "payslip_deductions".payslip_id));
--> statement-breakpoint
CREATE POLICY "payslip_deductions_delete" ON "payslip_deductions" FOR DELETE TO ufe_app USING (EXISTS (SELECT 1 FROM "payslips" p WHERE p.id = "payslip_deductions".payslip_id));
--> statement-breakpoint
ALTER TABLE "spend_lines" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "spend_lines_read" ON "spend_lines" FOR SELECT TO ufe_app USING (EXISTS (SELECT 1 FROM "spends" p WHERE p.id = "spend_lines".spend_id));
--> statement-breakpoint
CREATE POLICY "spend_lines_insert" ON "spend_lines" FOR INSERT TO ufe_app WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY "spend_lines_update" ON "spend_lines" FOR UPDATE TO ufe_app USING (EXISTS (SELECT 1 FROM "spends" p WHERE p.id = "spend_lines".spend_id));
--> statement-breakpoint
CREATE POLICY "spend_lines_delete" ON "spend_lines" FOR DELETE TO ufe_app USING (EXISTS (SELECT 1 FROM "spends" p WHERE p.id = "spend_lines".spend_id));
--> statement-breakpoint
ALTER TABLE "spend_attachments" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "spend_attachments_read" ON "spend_attachments" FOR SELECT TO ufe_app USING (EXISTS (SELECT 1 FROM "spends" p WHERE p.id = "spend_attachments".spend_id));
--> statement-breakpoint
CREATE POLICY "spend_attachments_insert" ON "spend_attachments" FOR INSERT TO ufe_app WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY "spend_attachments_update" ON "spend_attachments" FOR UPDATE TO ufe_app USING (EXISTS (SELECT 1 FROM "spends" p WHERE p.id = "spend_attachments".spend_id));
--> statement-breakpoint
CREATE POLICY "spend_attachments_delete" ON "spend_attachments" FOR DELETE TO ufe_app USING (EXISTS (SELECT 1 FROM "spends" p WHERE p.id = "spend_attachments".spend_id));
--> statement-breakpoint
ALTER TABLE "refund_lines" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "refund_lines_read" ON "refund_lines" FOR SELECT TO ufe_app USING (EXISTS (SELECT 1 FROM "refunds" p WHERE p.id = "refund_lines".refund_id));
--> statement-breakpoint
CREATE POLICY "refund_lines_insert" ON "refund_lines" FOR INSERT TO ufe_app WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY "refund_lines_update" ON "refund_lines" FOR UPDATE TO ufe_app USING (EXISTS (SELECT 1 FROM "refunds" p WHERE p.id = "refund_lines".refund_id));
--> statement-breakpoint
CREATE POLICY "refund_lines_delete" ON "refund_lines" FOR DELETE TO ufe_app USING (EXISTS (SELECT 1 FROM "refunds" p WHERE p.id = "refund_lines".refund_id));
--> statement-breakpoint
CREATE TABLE "access_audit" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid,
	"space_id" uuid NOT NULL,
	"target_kind" text NOT NULL,
	"target_id" uuid NOT NULL,
	"action" text NOT NULL,
	"outcome" text DEFAULT 'refused' NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "access_audit_target_known" CHECK ("access_audit"."target_kind" in ('account', 'entry')),
	CONSTRAINT "access_audit_outcome_known" CHECK ("access_audit"."outcome" in ('refused'))
);
--> statement-breakpoint
ALTER TABLE "access_audit" ADD CONSTRAINT "access_audit_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "access_audit" ADD CONSTRAINT "access_audit_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "access_audit_space_idx" ON "access_audit" USING btree ("space_id","at");
--> statement-breakpoint
-- Hand-written: the audit trail is append-only.
CREATE TRIGGER access_audit_immutable BEFORE UPDATE OR DELETE ON access_audit
  FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
-- AC-07.8: whether what a request named exists in the space but is unreadable to the asker — so the
-- refusal can be recorded while the answer stays a plain "not found".
CREATE FUNCTION ufe_hidden_account(account uuid, space uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT EXISTS (SELECT 1 FROM accounts a WHERE a.id = account AND a.space_id = space AND NOT ufe_account_readable(a.visibility, a.owner_user_id)) $$;
--> statement-breakpoint
CREATE FUNCTION ufe_hidden_entry(entry uuid, space uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT EXISTS (SELECT 1 FROM journal_entries e WHERE e.id = entry AND e.space_id = space) AND NOT ufe_entry_readable(entry) $$;
