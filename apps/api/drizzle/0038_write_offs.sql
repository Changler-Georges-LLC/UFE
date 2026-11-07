CREATE TABLE "sale_write_offs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"sale_id" uuid NOT NULL,
	"written_off_on" date NOT NULL,
	"amount_minor" bigint NOT NULL,
	"reason" text NOT NULL,
	"note" text,
	"entry_id" uuid NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sale_write_offs_amount_positive" CHECK ("sale_write_offs"."amount_minor" > 0),
	CONSTRAINT "sale_write_offs_reason_known" CHECK ("sale_write_offs"."reason" in ('customer_unreachable', 'customer_insolvent', 'disputed', 'too_small_to_pursue', 'other')),
	CONSTRAINT "sale_write_offs_other_explained" CHECK ("sale_write_offs"."reason" <> 'other' or length(btrim(coalesce("sale_write_offs"."note", ''))) > 0)
);
--> statement-breakpoint
ALTER TABLE "sale_write_offs" ADD CONSTRAINT "sale_write_offs_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_write_offs" ADD CONSTRAINT "sale_write_offs_sale_id_sales_id_fk" FOREIGN KEY ("sale_id") REFERENCES "public"."sales"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_write_offs" ADD CONSTRAINT "sale_write_offs_entry_id_journal_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_write_offs" ADD CONSTRAINT "sale_write_offs_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "sale_write_offs_sale_key" ON "sale_write_offs" USING btree ("sale_id");
--> statement-breakpoint
-- Hand-written: a write-off is history, and follows its entry's visibility (US-033).
CREATE TRIGGER sale_write_offs_immutable BEFORE UPDATE OR DELETE ON sale_write_offs
  FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
ALTER TABLE "sale_write_offs" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "sale_write_offs_read" ON "sale_write_offs" FOR SELECT TO ufe_app USING (ufe_entry_readable(entry_id));
--> statement-breakpoint
CREATE POLICY "sale_write_offs_insert" ON "sale_write_offs" FOR INSERT TO ufe_app WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY "sale_write_offs_update" ON "sale_write_offs" FOR UPDATE TO ufe_app USING (ufe_entry_readable(entry_id));
--> statement-breakpoint
CREATE POLICY "sale_write_offs_delete" ON "sale_write_offs" FOR DELETE TO ufe_app USING (ufe_entry_readable(entry_id));
--> statement-breakpoint
-- FR-090: every business already in the books gets the bad-debts account the template now includes.
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, visibility, owner_user_id, currency, created_at)
SELECT s.id, (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_expense'), '5160', 'expense', 'bad_debts', false, 'space', s.owner_user_id, s.functional_currency, now()
FROM spaces s WHERE s.kind = 'business'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'bad_debts');
