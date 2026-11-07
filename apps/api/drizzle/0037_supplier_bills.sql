CREATE TABLE "bill_payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"bill_id" uuid NOT NULL,
	"paid_on" date NOT NULL,
	"amount_minor" bigint NOT NULL,
	"money_account_id" uuid NOT NULL,
	"note" text,
	"entry_id" uuid NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bill_payments_amount_positive" CHECK ("bill_payments"."amount_minor" > 0)
);
--> statement-breakpoint
CREATE TABLE "supplier_bill_lines" (
	"bill_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"description" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	"expense_account_id" uuid NOT NULL,
	CONSTRAINT "supplier_bill_lines_bill_id_line_no_pk" PRIMARY KEY("bill_id","line_no"),
	CONSTRAINT "supplier_bill_lines_amount_positive" CHECK ("supplier_bill_lines"."amount_minor" > 0),
	CONSTRAINT "supplier_bill_lines_description_present" CHECK (length(btrim("supplier_bill_lines"."description")) > 0)
);
--> statement-breakpoint
CREATE TABLE "supplier_bills" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"supplier_id" uuid NOT NULL,
	"reference" text,
	"billed_on" date NOT NULL,
	"due_on" date NOT NULL,
	"total_minor" bigint NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"note" text,
	"entry_id" uuid NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "supplier_bills_total_positive" CHECK ("supplier_bills"."total_minor" > 0),
	CONSTRAINT "supplier_bills_state_known" CHECK ("supplier_bills"."state" in ('open', 'part_paid', 'paid', 'cancelled')),
	CONSTRAINT "supplier_bills_due_after_billed" CHECK ("supplier_bills"."due_on" >= "supplier_bills"."billed_on")
);
--> statement-breakpoint
CREATE TABLE "suppliers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"name" text NOT NULL,
	"tax_id" text,
	"email" text,
	"phone" text,
	"address" text,
	"payment_terms_days" integer DEFAULT 30 NOT NULL,
	"note" text,
	"archived_at" timestamp with time zone,
	"actor_user_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "suppliers_name_present" CHECK (length(btrim("suppliers"."name")) > 0),
	CONSTRAINT "suppliers_tax_id_digits" CHECK ("suppliers"."tax_id" is null or "suppliers"."tax_id" ~ '^([0-9]{9}|[0-9]{11})$'),
	CONSTRAINT "suppliers_terms_range" CHECK ("suppliers"."payment_terms_days" between 0 and 365)
);
--> statement-breakpoint
ALTER TABLE "bill_payments" ADD CONSTRAINT "bill_payments_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bill_payments" ADD CONSTRAINT "bill_payments_bill_id_supplier_bills_id_fk" FOREIGN KEY ("bill_id") REFERENCES "public"."supplier_bills"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bill_payments" ADD CONSTRAINT "bill_payments_money_account_id_accounts_id_fk" FOREIGN KEY ("money_account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bill_payments" ADD CONSTRAINT "bill_payments_entry_id_journal_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bill_payments" ADD CONSTRAINT "bill_payments_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_bill_lines" ADD CONSTRAINT "supplier_bill_lines_bill_id_supplier_bills_id_fk" FOREIGN KEY ("bill_id") REFERENCES "public"."supplier_bills"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_bill_lines" ADD CONSTRAINT "supplier_bill_lines_expense_account_id_accounts_id_fk" FOREIGN KEY ("expense_account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_bills" ADD CONSTRAINT "supplier_bills_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_bills" ADD CONSTRAINT "supplier_bills_supplier_id_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."suppliers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_bills" ADD CONSTRAINT "supplier_bills_entry_id_journal_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_bills" ADD CONSTRAINT "supplier_bills_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "bill_payments_idempotency_key" ON "bill_payments" USING btree ("space_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "bill_payments_bill_idx" ON "bill_payments" USING btree ("bill_id");--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_bills_idempotency_key" ON "supplier_bills" USING btree ("space_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_bills_reference_key" ON "supplier_bills" USING btree ("supplier_id","reference") WHERE "supplier_bills"."reference" is not null;--> statement-breakpoint
CREATE INDEX "supplier_bills_space_due_idx" ON "supplier_bills" USING btree ("space_id","due_on");--> statement-breakpoint
CREATE UNIQUE INDEX "suppliers_idempotency_key" ON "suppliers" USING btree ("space_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "suppliers_space_idx" ON "suppliers" USING btree ("space_id");
--> statement-breakpoint
-- Hand-written: bill lines and payments are history (a correction is a reversal); bills and payments follow their entry's visibility (US-033).
CREATE TRIGGER supplier_bill_lines_immutable BEFORE UPDATE OR DELETE ON supplier_bill_lines
  FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
CREATE TRIGGER bill_payments_immutable BEFORE UPDATE OR DELETE ON bill_payments
  FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
ALTER TABLE "supplier_bills" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "supplier_bills_read" ON "supplier_bills" FOR SELECT TO ufe_app USING (ufe_entry_readable(entry_id));
--> statement-breakpoint
CREATE POLICY "supplier_bills_insert" ON "supplier_bills" FOR INSERT TO ufe_app WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY "supplier_bills_update" ON "supplier_bills" FOR UPDATE TO ufe_app USING (ufe_entry_readable(entry_id));
--> statement-breakpoint
CREATE POLICY "supplier_bills_delete" ON "supplier_bills" FOR DELETE TO ufe_app USING (ufe_entry_readable(entry_id));
--> statement-breakpoint
ALTER TABLE "bill_payments" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "bill_payments_read" ON "bill_payments" FOR SELECT TO ufe_app USING (ufe_entry_readable(entry_id));
--> statement-breakpoint
CREATE POLICY "bill_payments_insert" ON "bill_payments" FOR INSERT TO ufe_app WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY "bill_payments_update" ON "bill_payments" FOR UPDATE TO ufe_app USING (ufe_entry_readable(entry_id));
--> statement-breakpoint
CREATE POLICY "bill_payments_delete" ON "bill_payments" FOR DELETE TO ufe_app USING (ufe_entry_readable(entry_id));
--> statement-breakpoint
ALTER TABLE "supplier_bill_lines" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "supplier_bill_lines_read" ON "supplier_bill_lines" FOR SELECT TO ufe_app USING (EXISTS (SELECT 1 FROM "supplier_bills" p WHERE p.id = "supplier_bill_lines".bill_id));
--> statement-breakpoint
CREATE POLICY "supplier_bill_lines_insert" ON "supplier_bill_lines" FOR INSERT TO ufe_app WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY "supplier_bill_lines_update" ON "supplier_bill_lines" FOR UPDATE TO ufe_app USING (EXISTS (SELECT 1 FROM "supplier_bills" p WHERE p.id = "supplier_bill_lines".bill_id));
--> statement-breakpoint
CREATE POLICY "supplier_bill_lines_delete" ON "supplier_bill_lines" FOR DELETE TO ufe_app USING (EXISTS (SELECT 1 FROM "supplier_bills" p WHERE p.id = "supplier_bill_lines".bill_id));
