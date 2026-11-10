CREATE TABLE "landed_cost_allocations" (
	"space_id" uuid NOT NULL,
	"landed_cost_id" uuid NOT NULL,
	"purchase_movement_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"weight" bigint NOT NULL,
	"allocated_minor" bigint NOT NULL,
	CONSTRAINT "landed_cost_allocations_landed_cost_id_purchase_movement_id_pk" PRIMARY KEY("landed_cost_id","purchase_movement_id"),
	CONSTRAINT "landed_cost_allocations_weight" CHECK ("landed_cost_allocations"."weight" > 0),
	CONSTRAINT "landed_cost_allocations_amount" CHECK ("landed_cost_allocations"."allocated_minor" >= 0)
);
--> statement-breakpoint
CREATE TABLE "landed_cost_charges" (
	"space_id" uuid NOT NULL,
	"landed_cost_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"description" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	"money_account_id" uuid NOT NULL,
	CONSTRAINT "landed_cost_charges_landed_cost_id_line_no_pk" PRIMARY KEY("landed_cost_id","line_no"),
	CONSTRAINT "landed_cost_charges_amount" CHECK ("landed_cost_charges"."amount_minor" > 0),
	CONSTRAINT "landed_cost_charges_description" CHECK (length(btrim("landed_cost_charges"."description")) > 0)
);
--> statement-breakpoint
CREATE TABLE "landed_costs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"landed_on" date NOT NULL,
	"reference" text,
	"basis" text NOT NULL,
	"total_charges_minor" bigint NOT NULL,
	"entry_id" uuid NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "landed_costs_basis_known" CHECK ("landed_costs"."basis" in ('value', 'quantity')),
	CONSTRAINT "landed_costs_total" CHECK ("landed_costs"."total_charges_minor" > 0)
);
--> statement-breakpoint
ALTER TABLE "stock_movements" DROP CONSTRAINT "stock_movements_kind_known";--> statement-breakpoint
ALTER TABLE "stock_movements" DROP CONSTRAINT "stock_movements_quantity_nonzero";--> statement-breakpoint
ALTER TABLE "stock_movements" ADD COLUMN "landed_cost_id" uuid;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD COLUMN "applies_to_movement_id" uuid;--> statement-breakpoint
ALTER TABLE "landed_cost_allocations" ADD CONSTRAINT "landed_cost_allocations_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "landed_cost_allocations" ADD CONSTRAINT "landed_cost_allocations_landed_cost_id_landed_costs_id_fk" FOREIGN KEY ("landed_cost_id") REFERENCES "public"."landed_costs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "landed_cost_allocations" ADD CONSTRAINT "landed_cost_allocations_purchase_movement_id_stock_movements_id_fk" FOREIGN KEY ("purchase_movement_id") REFERENCES "public"."stock_movements"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "landed_cost_allocations" ADD CONSTRAINT "landed_cost_allocations_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "landed_cost_charges" ADD CONSTRAINT "landed_cost_charges_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "landed_cost_charges" ADD CONSTRAINT "landed_cost_charges_landed_cost_id_landed_costs_id_fk" FOREIGN KEY ("landed_cost_id") REFERENCES "public"."landed_costs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "landed_cost_charges" ADD CONSTRAINT "landed_cost_charges_money_account_id_accounts_id_fk" FOREIGN KEY ("money_account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "landed_costs" ADD CONSTRAINT "landed_costs_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "landed_costs" ADD CONSTRAINT "landed_costs_entry_id_journal_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "landed_costs" ADD CONSTRAINT "landed_costs_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "landed_costs_idempotency_key" ON "landed_costs" USING btree ("space_id","idempotency_key");--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_landed_cost_id_landed_costs_id_fk" FOREIGN KEY ("landed_cost_id") REFERENCES "public"."landed_costs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_applies_to_movement_id_stock_movements_id_fk" FOREIGN KEY ("applies_to_movement_id") REFERENCES "public"."stock_movements"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_landed_cost" CHECK ("stock_movements"."kind" <> 'landed_cost' or ("stock_movements"."quantity_milli" = 0 and "stock_movements"."value_minor" > 0 and "stock_movements"."landed_cost_id" is not null and "stock_movements"."applies_to_movement_id" is not null));--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_kind_known" CHECK ("stock_movements"."kind" in ('purchase', 'sale', 'adjustment', 'method_change', 'landed_cost'));--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_quantity_nonzero" CHECK ("stock_movements"."quantity_milli" <> 0 or "stock_movements"."kind" in ('method_change', 'landed_cost'));--> statement-breakpoint
-- FR-284: a landed cost, its charges and its allocation are history — never changed or removed.
CREATE TRIGGER landed_costs_immutable BEFORE UPDATE OR DELETE ON landed_costs FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
CREATE TRIGGER landed_cost_charges_immutable BEFORE UPDATE OR DELETE ON landed_cost_charges FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
CREATE TRIGGER landed_cost_allocations_immutable BEFORE UPDATE OR DELETE ON landed_cost_allocations FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
-- INV-35: at commit, a landed cost's charges and its allocation each sum exactly to its total.
CREATE FUNCTION ufe_landed_cost_sums() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_total bigint;
  v_charges bigint;
  v_allocated bigint;
BEGIN
  SELECT total_charges_minor INTO v_total FROM landed_costs WHERE id = NEW.id;
  SELECT coalesce(sum(amount_minor), 0) INTO v_charges FROM landed_cost_charges WHERE landed_cost_id = NEW.id;
  SELECT coalesce(sum(allocated_minor), 0) INTO v_allocated FROM landed_cost_allocations WHERE landed_cost_id = NEW.id;
  IF v_charges <> v_total OR v_allocated <> v_total THEN
    RAISE EXCEPTION 'landed cost % does not sum: total %, charges %, allocated %', NEW.id, v_total, v_charges, v_allocated USING ERRCODE = 'UF022';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER landed_costs_sum AFTER INSERT ON landed_costs DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ufe_landed_cost_sums();
--> statement-breakpoint
SELECT ufe_audit_attach('landed_costs', '', 'space_id', 'id');
--> statement-breakpoint
SELECT ufe_audit_attach('landed_cost_charges', '', 'space_id', 'landed_cost_id');
--> statement-breakpoint
SELECT ufe_audit_attach('landed_cost_allocations', '', 'space_id', 'landed_cost_id');
