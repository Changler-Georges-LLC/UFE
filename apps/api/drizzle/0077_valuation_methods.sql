CREATE TABLE "item_classes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"name" text NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "item_classes_name_present" CHECK (length(btrim("item_classes"."name")) > 0)
);
--> statement-breakpoint
CREATE TABLE "valuation_methods" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"class_id" uuid,
	"version" integer NOT NULL,
	"method" text NOT NULL,
	"decided_on" date NOT NULL,
	"reviewer_name" text NOT NULL,
	"reason" text,
	"effect_minor" bigint NOT NULL,
	"entry_id" uuid,
	"actor_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "valuation_methods_known" CHECK ("valuation_methods"."method" in ('weighted_average', 'fifo')),
	CONSTRAINT "valuation_methods_version_positive" CHECK ("valuation_methods"."version" >= 1),
	CONSTRAINT "valuation_methods_reviewer" CHECK (length(btrim("valuation_methods"."reviewer_name")) > 0),
	CONSTRAINT "valuation_methods_effect_entry" CHECK (("valuation_methods"."effect_minor" = 0) = ("valuation_methods"."entry_id" is null))
);
--> statement-breakpoint
ALTER TABLE "stock_movements" DROP CONSTRAINT "stock_movements_kind_known";--> statement-breakpoint
ALTER TABLE "stock_movements" DROP CONSTRAINT "stock_movements_quantity_nonzero";--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "class_id" uuid;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD COLUMN "valuation_method_id" uuid;--> statement-breakpoint
ALTER TABLE "item_classes" ADD CONSTRAINT "item_classes_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "item_classes" ADD CONSTRAINT "item_classes_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "valuation_methods" ADD CONSTRAINT "valuation_methods_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "valuation_methods" ADD CONSTRAINT "valuation_methods_class_id_item_classes_id_fk" FOREIGN KEY ("class_id") REFERENCES "public"."item_classes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "valuation_methods" ADD CONSTRAINT "valuation_methods_entry_id_journal_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "valuation_methods" ADD CONSTRAINT "valuation_methods_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "item_classes_name" ON "item_classes" USING btree ("space_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "valuation_methods_version" ON "valuation_methods" USING btree ("space_id",coalesce("class_id", '00000000-0000-0000-0000-000000000000'::uuid),"version");--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_class_id_item_classes_id_fk" FOREIGN KEY ("class_id") REFERENCES "public"."item_classes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_valuation_method_id_valuation_methods_id_fk" FOREIGN KEY ("valuation_method_id") REFERENCES "public"."valuation_methods"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_method_change" CHECK ("stock_movements"."kind" <> 'method_change' or ("stock_movements"."quantity_milli" = 0 and "stock_movements"."value_minor" <> 0 and "stock_movements"."valuation_method_id" is not null));--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_kind_known" CHECK ("stock_movements"."kind" in ('purchase', 'sale', 'adjustment', 'method_change'));--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_quantity_nonzero" CHECK ("stock_movements"."quantity_milli" <> 0 or "stock_movements"."kind" = 'method_change');--> statement-breakpoint
-- US-122: every business already in the books gets the method-change account, at the first free code from 5180.
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, visibility, owner_user_id, currency, created_at)
SELECT s.id, (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_expense'),
       (SELECT c::text FROM generate_series(5180, 5199) c
         WHERE NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.code = c::text) ORDER BY c LIMIT 1),
       'expense', 'inventory_method_effect', false, 'space', s.owner_user_id, s.functional_currency, now()
FROM spaces s
WHERE s.kind = 'business'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'inventory_method_effect');
--> statement-breakpoint
-- FR-281, FR-283: a method version — its date, reviewer and effect — is history: never changed or removed.
CREATE TRIGGER valuation_methods_immutable BEFORE UPDATE OR DELETE ON valuation_methods FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
SELECT ufe_audit_attach('item_classes', '', 'space_id', 'id');
--> statement-breakpoint
SELECT ufe_audit_attach('valuation_methods', '', 'space_id', 'id');
