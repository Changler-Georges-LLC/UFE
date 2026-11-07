CREATE TABLE "customers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"name" text NOT NULL,
	"tax_id" text,
	"email" text,
	"phone" text,
	"address" text,
	"credit_terms_days" integer DEFAULT 30 NOT NULL,
	"note" text,
	"archived_at" timestamp with time zone,
	"actor_user_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "customers_name_present" CHECK (length(btrim("customers"."name")) > 0),
	CONSTRAINT "customers_tax_id_digits" CHECK ("customers"."tax_id" is null or "customers"."tax_id" ~ '^([0-9]{9}|[0-9]{11})$'),
	CONSTRAINT "customers_terms_range" CHECK ("customers"."credit_terms_days" between 0 and 365)
);
--> statement-breakpoint
CREATE TABLE "sale_lines" (
	"sale_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"description" text NOT NULL,
	"quantity_milli" bigint NOT NULL,
	"unit_price_minor" bigint NOT NULL,
	"amount_minor" bigint NOT NULL,
	"revenue_account_id" uuid NOT NULL,
	CONSTRAINT "sale_lines_sale_id_line_no_pk" PRIMARY KEY("sale_id","line_no"),
	CONSTRAINT "sale_lines_quantity_positive" CHECK ("sale_lines"."quantity_milli" > 0),
	CONSTRAINT "sale_lines_price_not_negative" CHECK ("sale_lines"."unit_price_minor" >= 0),
	CONSTRAINT "sale_lines_amount_not_negative" CHECK ("sale_lines"."amount_minor" >= 0),
	CONSTRAINT "sale_lines_description_present" CHECK (length(btrim("sale_lines"."description")) > 0)
);
--> statement-breakpoint
CREATE TABLE "sales" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"customer_id" uuid,
	"reference" text NOT NULL,
	"sold_on" date NOT NULL,
	"due_on" date,
	"money_account_id" uuid,
	"total_minor" bigint NOT NULL,
	"state" text NOT NULL,
	"note" text,
	"entry_id" uuid NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sales_kind_known" CHECK ("sales"."kind" in ('cash', 'credit')),
	CONSTRAINT "sales_state_known" CHECK ("sales"."state" in ('open', 'part_paid', 'paid', 'written_off', 'cancelled')),
	CONSTRAINT "sales_total_positive" CHECK ("sales"."total_minor" > 0),
	CONSTRAINT "sales_credit_shape" CHECK (("sales"."kind" = 'credit' and "sales"."customer_id" is not null and "sales"."due_on" is not null and "sales"."money_account_id" is null) or ("sales"."kind" = 'cash' and "sales"."due_on" is null and "sales"."money_account_id" is not null)),
	CONSTRAINT "sales_due_after_sold" CHECK ("sales"."due_on" is null or "sales"."due_on" >= "sales"."sold_on"),
	CONSTRAINT "sales_cash_is_paid" CHECK ("sales"."kind" = 'credit' or "sales"."state" = 'paid'),
	CONSTRAINT "sales_reference_present" CHECK (length(btrim("sales"."reference")) > 0)
);
--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customers" ADD CONSTRAINT "customers_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_lines" ADD CONSTRAINT "sale_lines_sale_id_sales_id_fk" FOREIGN KEY ("sale_id") REFERENCES "public"."sales"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_lines" ADD CONSTRAINT "sale_lines_revenue_account_id_accounts_id_fk" FOREIGN KEY ("revenue_account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_money_account_id_accounts_id_fk" FOREIGN KEY ("money_account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_entry_id_journal_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "customers_idempotency_key" ON "customers" USING btree ("space_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "customers_space_idx" ON "customers" USING btree ("space_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sales_idempotency_key" ON "sales" USING btree ("space_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "sales_reference_key" ON "sales" USING btree ("space_id","reference");--> statement-breakpoint
CREATE INDEX "sales_customer_idx" ON "sales" USING btree ("space_id","customer_id");--> statement-breakpoint
CREATE INDEX "sales_space_sold_idx" ON "sales" USING btree ("space_id","sold_on");
--> statement-breakpoint
-- Hand-written: a sale and its lines are history (a correction is a reversal), and follow the visibility of its entry (US-033).
CREATE TRIGGER sale_lines_immutable BEFORE UPDATE OR DELETE ON sale_lines
  FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
ALTER TABLE "sales" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "sales_read" ON "sales" FOR SELECT TO ufe_app USING (ufe_entry_readable(entry_id));
--> statement-breakpoint
CREATE POLICY "sales_insert" ON "sales" FOR INSERT TO ufe_app WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY "sales_update" ON "sales" FOR UPDATE TO ufe_app USING (ufe_entry_readable(entry_id));
--> statement-breakpoint
CREATE POLICY "sales_delete" ON "sales" FOR DELETE TO ufe_app USING (ufe_entry_readable(entry_id));
--> statement-breakpoint
ALTER TABLE "sale_lines" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "sale_lines_read" ON "sale_lines" FOR SELECT TO ufe_app USING (EXISTS (SELECT 1 FROM "sales" p WHERE p.id = "sale_lines".sale_id));
--> statement-breakpoint
CREATE POLICY "sale_lines_insert" ON "sale_lines" FOR INSERT TO ufe_app WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY "sale_lines_update" ON "sale_lines" FOR UPDATE TO ufe_app USING (EXISTS (SELECT 1 FROM "sales" p WHERE p.id = "sale_lines".sale_id));
--> statement-breakpoint
CREATE POLICY "sale_lines_delete" ON "sale_lines" FOR DELETE TO ufe_app USING (EXISTS (SELECT 1 FROM "sales" p WHERE p.id = "sale_lines".sale_id));
