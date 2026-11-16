CREATE TABLE "items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"name" text NOT NULL,
	"unit" text NOT NULL,
	"kind" text NOT NULL,
	"cost_minor" bigint DEFAULT 0 NOT NULL,
	"price_minor" bigint DEFAULT 0 NOT NULL,
	"archived_at" timestamp with time zone,
	"actor_user_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "items_kind_known" CHECK ("items"."kind" in ('tracked', 'service')),
	CONSTRAINT "items_cost_not_negative" CHECK ("items"."cost_minor" >= 0),
	CONSTRAINT "items_price_not_negative" CHECK ("items"."price_minor" >= 0),
	CONSTRAINT "items_name_present" CHECK (length(btrim("items"."name")) > 0),
	CONSTRAINT "items_unit_present" CHECK (length(btrim("items"."unit")) > 0)
);
--> statement-breakpoint
CREATE TABLE "stock_movements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"moved_on" date NOT NULL,
	"quantity_milli" bigint NOT NULL,
	"value_minor" bigint NOT NULL,
	"sale_id" uuid,
	"bill_id" uuid,
	"idempotency_key" text,
	"request_hash" text,
	"note" text,
	"entry_id" uuid NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_movements_kind_known" CHECK ("stock_movements"."kind" in ('purchase', 'sale')),
	CONSTRAINT "stock_movements_quantity_nonzero" CHECK ("stock_movements"."quantity_milli" <> 0),
	CONSTRAINT "stock_movements_purchase_in" CHECK ("stock_movements"."kind" <> 'purchase' or ("stock_movements"."quantity_milli" > 0 and "stock_movements"."value_minor" > 0)),
	CONSTRAINT "stock_movements_sale_out" CHECK ("stock_movements"."kind" <> 'sale' or ("stock_movements"."quantity_milli" < 0 and "stock_movements"."value_minor" <= 0 and "stock_movements"."sale_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "control_incidents" DROP CONSTRAINT "control_incidents_control_known";--> statement-breakpoint
ALTER TABLE "sale_lines" ADD COLUMN "item_id" uuid;--> statement-breakpoint
ALTER TABLE "sales" ADD COLUMN "cogs_entry_id" uuid;--> statement-breakpoint
ALTER TABLE "supplier_bill_lines" ADD COLUMN "item_id" uuid;--> statement-breakpoint
ALTER TABLE "supplier_bill_lines" ADD COLUMN "quantity_milli" bigint;--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_sale_id_sales_id_fk" FOREIGN KEY ("sale_id") REFERENCES "public"."sales"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_bill_id_supplier_bills_id_fk" FOREIGN KEY ("bill_id") REFERENCES "public"."supplier_bills"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_entry_id_journal_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "items_idempotency_key" ON "items" USING btree ("space_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "items_name_key" ON "items" USING btree ("space_id",lower("name"));--> statement-breakpoint
CREATE INDEX "stock_movements_item_idx" ON "stock_movements" USING btree ("item_id","moved_on");--> statement-breakpoint
CREATE UNIQUE INDEX "stock_movements_idempotency_key" ON "stock_movements" USING btree ("space_id","idempotency_key") WHERE "stock_movements"."idempotency_key" is not null;--> statement-breakpoint
ALTER TABLE "sale_lines" ADD CONSTRAINT "sale_lines_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_cogs_entry_id_journal_entries_id_fk" FOREIGN KEY ("cogs_entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_bill_lines" ADD CONSTRAINT "supplier_bill_lines_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "control_incidents" ADD CONSTRAINT "control_incidents_control_known" CHECK ("control_incidents"."control" in ('receivables', 'payables', 'inventory'));--> statement-breakpoint
ALTER TABLE "supplier_bill_lines" ADD CONSTRAINT "supplier_bill_lines_item_quantity" CHECK (("supplier_bill_lines"."item_id" is null) = ("supplier_bill_lines"."quantity_milli" is null) and ("supplier_bill_lines"."quantity_milli" is null or "supplier_bill_lines"."quantity_milli" > 0));--> statement-breakpoint
-- Hand-written: a stock movement is history, and follows its entry's visibility (US-033).
CREATE TRIGGER stock_movements_immutable BEFORE UPDATE OR DELETE ON stock_movements
  FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
ALTER TABLE "stock_movements" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "stock_movements_read" ON "stock_movements" FOR SELECT TO ufe_app USING (ufe_entry_readable(entry_id));
--> statement-breakpoint
CREATE POLICY "stock_movements_insert" ON "stock_movements" FOR INSERT TO ufe_app WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY "stock_movements_update" ON "stock_movements" FOR UPDATE TO ufe_app USING (ufe_entry_readable(entry_id));
--> statement-breakpoint
CREATE POLICY "stock_movements_delete" ON "stock_movements" FOR DELETE TO ufe_app USING (ufe_entry_readable(entry_id));
--> statement-breakpoint
-- US-047: the inventory account is a control too — it equals the value of the stock on hand, checked
-- after every posting alongside receivables and payables (US-046).
CREATE OR REPLACE FUNCTION ufe_control_figures(p_space uuid)
RETURNS TABLE (control text, ledger_minor numeric, open_items_minor numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT 'receivables',
    (SELECT coalesce(sum(CASE WHEN l.direction = 'debit' THEN l.amount_minor ELSE -l.amount_minor END), 0)
       FROM journal_lines l JOIN accounts a ON a.id = l.account_id
      WHERE a.space_id = p_space AND a.template_key = 'receivables'),
    (SELECT coalesce(sum(s.total_minor), 0) FROM sales s
      WHERE s.space_id = p_space AND s.kind = 'credit' AND s.state <> 'cancelled')
    - (SELECT coalesce(sum(p.amount_minor + p.discount_minor), 0) FROM sale_payments p JOIN sales s ON s.id = p.sale_id
        WHERE p.space_id = p_space AND s.state <> 'cancelled')
    - (SELECT coalesce(sum(w.amount_minor), 0) FROM sale_write_offs w WHERE w.space_id = p_space)
  UNION ALL
  SELECT 'payables',
    (SELECT coalesce(sum(CASE WHEN l.direction = 'credit' THEN l.amount_minor ELSE -l.amount_minor END), 0)
       FROM journal_lines l JOIN accounts a ON a.id = l.account_id
      WHERE a.space_id = p_space AND a.template_key = 'payables'),
    (SELECT coalesce(sum(b.total_minor), 0) FROM supplier_bills b
      WHERE b.space_id = p_space AND b.state <> 'cancelled')
    - (SELECT coalesce(sum(p.amount_minor), 0) FROM bill_payments p JOIN supplier_bills b ON b.id = p.bill_id
        WHERE p.space_id = p_space AND b.state <> 'cancelled')
  UNION ALL
  SELECT 'inventory',
    (SELECT coalesce(sum(CASE WHEN l.direction = 'debit' THEN l.amount_minor ELSE -l.amount_minor END), 0)
       FROM journal_lines l JOIN accounts a ON a.id = l.account_id
      WHERE a.space_id = p_space AND a.template_key = 'inventory'),
    (SELECT coalesce(sum(m.value_minor), 0) FROM stock_movements m WHERE m.space_id = p_space)
$$;
