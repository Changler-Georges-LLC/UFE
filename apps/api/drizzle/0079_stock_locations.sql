CREATE TABLE "stock_count_lines" (
	"space_id" uuid NOT NULL,
	"count_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"expected_milli" bigint NOT NULL,
	"counted_milli" bigint NOT NULL,
	"variance_milli" bigint NOT NULL,
	"resolution" text,
	"reason" text,
	"adjustment_movement_id" uuid,
	"resolved_by" uuid,
	"resolved_at" timestamp with time zone,
	CONSTRAINT "stock_count_lines_count_id_item_id_pk" PRIMARY KEY("count_id","item_id"),
	CONSTRAINT "stock_count_lines_counted" CHECK ("stock_count_lines"."counted_milli" >= 0 and "stock_count_lines"."expected_milli" >= 0),
	CONSTRAINT "stock_count_lines_variance" CHECK ("stock_count_lines"."variance_milli" = "stock_count_lines"."counted_milli" - "stock_count_lines"."expected_milli"),
	CONSTRAINT "stock_count_lines_resolution_known" CHECK ("stock_count_lines"."resolution" is null or "stock_count_lines"."resolution" in ('matched', 'adjusted', 'carried')),
	CONSTRAINT "stock_count_lines_matched" CHECK (("stock_count_lines"."variance_milli" = 0) = ("stock_count_lines"."resolution" is not distinct from 'matched')),
	CONSTRAINT "stock_count_lines_adjusted" CHECK (("stock_count_lines"."resolution" is not distinct from 'adjusted') = ("stock_count_lines"."adjustment_movement_id" is not null)),
	CONSTRAINT "stock_count_lines_carried" CHECK ("stock_count_lines"."resolution" is distinct from 'carried' or length(btrim(coalesce("stock_count_lines"."reason", ''))) >= 5)
);
--> statement-breakpoint
CREATE TABLE "stock_counts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"location_id" uuid NOT NULL,
	"counted_on" date NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "stock_locations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"name" text,
	"is_default" boolean DEFAULT false NOT NULL,
	"archived_at" timestamp with time zone,
	"actor_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_locations_named" CHECK ("stock_locations"."is_default" or length(btrim(coalesce("stock_locations"."name", ''))) > 0),
	CONSTRAINT "stock_locations_default_open" CHECK (not "stock_locations"."is_default" or "stock_locations"."archived_at" is null)
);
--> statement-breakpoint
CREATE TABLE "stock_transfers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"from_location_id" uuid NOT NULL,
	"to_location_id" uuid NOT NULL,
	"quantity_milli" bigint NOT NULL,
	"state" text DEFAULT 'in_transit' NOT NULL,
	"sent_on" date NOT NULL,
	"received_on" date,
	"note" text,
	"actor_user_id" uuid NOT NULL,
	"received_by" uuid,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_transfers_state_known" CHECK ("stock_transfers"."state" in ('in_transit', 'received')),
	CONSTRAINT "stock_transfers_two_places" CHECK ("stock_transfers"."from_location_id" <> "stock_transfers"."to_location_id"),
	CONSTRAINT "stock_transfers_quantity" CHECK ("stock_transfers"."quantity_milli" > 0),
	CONSTRAINT "stock_transfers_received" CHECK (("stock_transfers"."state" = 'received') = ("stock_transfers"."received_on" is not null) and ("stock_transfers"."received_on" is null or "stock_transfers"."received_on" >= "stock_transfers"."sent_on"))
);
--> statement-breakpoint
ALTER TABLE "stock_movements" ADD COLUMN "location_id" uuid;--> statement-breakpoint
ALTER TABLE "stock_count_lines" ADD CONSTRAINT "stock_count_lines_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_count_lines" ADD CONSTRAINT "stock_count_lines_count_id_stock_counts_id_fk" FOREIGN KEY ("count_id") REFERENCES "public"."stock_counts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_count_lines" ADD CONSTRAINT "stock_count_lines_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_count_lines" ADD CONSTRAINT "stock_count_lines_adjustment_movement_id_stock_movements_id_fk" FOREIGN KEY ("adjustment_movement_id") REFERENCES "public"."stock_movements"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_count_lines" ADD CONSTRAINT "stock_count_lines_resolved_by_users_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_location_id_stock_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."stock_locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_locations" ADD CONSTRAINT "stock_locations_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_locations" ADD CONSTRAINT "stock_locations_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_from_location_id_stock_locations_id_fk" FOREIGN KEY ("from_location_id") REFERENCES "public"."stock_locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_to_location_id_stock_locations_id_fk" FOREIGN KEY ("to_location_id") REFERENCES "public"."stock_locations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transfers" ADD CONSTRAINT "stock_transfers_received_by_users_id_fk" FOREIGN KEY ("received_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "stock_counts_idempotency_key" ON "stock_counts" USING btree ("space_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "stock_locations_one_default" ON "stock_locations" USING btree ("space_id") WHERE "stock_locations"."is_default";--> statement-breakpoint
CREATE UNIQUE INDEX "stock_locations_name" ON "stock_locations" USING btree ("space_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "stock_transfers_idempotency_key" ON "stock_transfers" USING btree ("space_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "stock_transfers_item_idx" ON "stock_transfers" USING btree ("item_id");--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_location_id_stock_locations_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."stock_locations"("id") ON DELETE no action ON UPDATE no action;

--> statement-breakpoint
-- FR-285: a business's default location, made on first use — the place every movement goes when none is named.
CREATE FUNCTION ufe_default_location(p_space uuid) RETURNS uuid
LANGUAGE plpgsql AS $$
DECLARE
  v_id uuid;
BEGIN
  SELECT id INTO v_id FROM stock_locations WHERE space_id = p_space AND is_default;
  IF v_id IS NULL THEN
    INSERT INTO stock_locations (space_id, name, is_default) VALUES (p_space, NULL, true)
      ON CONFLICT DO NOTHING;
    SELECT id INTO v_id FROM stock_locations WHERE space_id = p_space AND is_default;
  END IF;
  RETURN v_id;
END $$;
--> statement-breakpoint
-- Everything already on the shelves is at the default location.
ALTER TABLE stock_movements DISABLE TRIGGER USER;
--> statement-breakpoint
UPDATE stock_movements m SET location_id = ufe_default_location(m.space_id) WHERE m.quantity_milli <> 0 AND m.location_id IS NULL;
--> statement-breakpoint
ALTER TABLE stock_movements ENABLE TRIGGER USER;
--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_location" CHECK (("stock_movements"."quantity_milli" = 0) = ("stock_movements"."location_id" is null));
--> statement-breakpoint
-- FR-285: a movement of quantity with no location named happens at the default; one named must be this business's.
CREATE FUNCTION ufe_stock_movement_location() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.quantity_milli <> 0 AND NEW.location_id IS NULL THEN
    NEW.location_id := ufe_default_location(NEW.space_id);
  END IF;
  IF NEW.location_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM stock_locations l WHERE l.id = NEW.location_id AND l.space_id = NEW.space_id) THEN
    RAISE EXCEPTION 'location % is not this business''s', NEW.location_id USING ERRCODE = 'UF023';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER stock_movements_location BEFORE INSERT ON stock_movements FOR EACH ROW EXECUTE FUNCTION ufe_stock_movement_location();
--> statement-breakpoint
-- FR-286: a transfer is fixed once sent; the only change it takes is arriving, once.
CREATE FUNCTION ufe_stock_transfer_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.state <> 'in_transit' OR NEW.state <> 'received'
     OR (NEW.space_id, NEW.item_id, NEW.from_location_id, NEW.to_location_id, NEW.quantity_milli, NEW.sent_on, NEW.actor_user_id, NEW.idempotency_key, NEW.created_at)
        IS DISTINCT FROM (OLD.space_id, OLD.item_id, OLD.from_location_id, OLD.to_location_id, OLD.quantity_milli, OLD.sent_on, OLD.actor_user_id, OLD.idempotency_key, OLD.created_at) THEN
    RAISE EXCEPTION 'a transfer is fixed once sent; it is received once' USING ERRCODE = 'UF023';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER stock_transfers_guard BEFORE UPDATE OR DELETE ON stock_transfers FOR EACH ROW EXECUTE FUNCTION ufe_stock_transfer_guard();
--> statement-breakpoint
-- FR-287: a count is history; a line's figures are fixed, and its resolution is recorded once.
CREATE TRIGGER stock_counts_immutable BEFORE UPDATE OR DELETE ON stock_counts FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
CREATE FUNCTION ufe_count_line_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.resolution IS NOT NULL
     OR (NEW.space_id, NEW.count_id, NEW.item_id, NEW.expected_milli, NEW.counted_milli, NEW.variance_milli)
        IS DISTINCT FROM (OLD.space_id, OLD.count_id, OLD.item_id, OLD.expected_milli, OLD.counted_milli, OLD.variance_milli) THEN
    RAISE EXCEPTION 'a counted line is fixed; its resolution is recorded once' USING ERRCODE = 'UF023';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER stock_count_lines_guard BEFORE UPDATE OR DELETE ON stock_count_lines FOR EACH ROW EXECUTE FUNCTION ufe_count_line_guard();
--> statement-breakpoint
SELECT ufe_audit_attach('stock_locations', '', 'space_id', 'id');
--> statement-breakpoint
SELECT ufe_audit_attach('stock_transfers', '', 'space_id', 'id');
--> statement-breakpoint
SELECT ufe_audit_attach('stock_counts', '', 'space_id', 'id');
--> statement-breakpoint
SELECT ufe_audit_attach('stock_count_lines', '', 'space_id', 'count_id');
