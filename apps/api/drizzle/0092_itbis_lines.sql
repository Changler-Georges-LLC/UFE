ALTER TABLE "sale_lines" ADD COLUMN "itbis_treatment" text;--> statement-breakpoint
ALTER TABLE "sale_lines" ADD COLUMN "itbis_bp" integer;--> statement-breakpoint
ALTER TABLE "sale_lines" ADD COLUMN "itbis_minor" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "sales" ADD COLUMN "itbis_minor" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "sales" ADD COLUMN "itbis_rule_set_id" uuid;--> statement-breakpoint
ALTER TABLE "supplier_bill_lines" ADD COLUMN "itbis_treatment" text;--> statement-breakpoint
ALTER TABLE "supplier_bill_lines" ADD COLUMN "itbis_bp" integer;--> statement-breakpoint
ALTER TABLE "supplier_bill_lines" ADD COLUMN "itbis_minor" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "supplier_bills" ADD COLUMN "itbis_minor" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "supplier_bills" ADD COLUMN "itbis_rule_set_id" uuid;--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_itbis_rule_set_id_rule_sets_id_fk" FOREIGN KEY ("itbis_rule_set_id") REFERENCES "public"."rule_sets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_bills" ADD CONSTRAINT "supplier_bills_itbis_rule_set_id_rule_sets_id_fk" FOREIGN KEY ("itbis_rule_set_id") REFERENCES "public"."rule_sets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sale_lines" ADD CONSTRAINT "sale_lines_itbis" CHECK (("sale_lines"."itbis_treatment" is null or "sale_lines"."itbis_treatment" in ('general', 'reduced', 'exempt', 'zero')) and coalesce("sale_lines"."itbis_treatment" in ('general', 'reduced'), false) = ("sale_lines"."itbis_bp" is not null) and ("sale_lines"."itbis_bp" is not null or "sale_lines"."itbis_minor" = 0) and "sale_lines"."itbis_minor" >= 0);--> statement-breakpoint
ALTER TABLE "sales" ADD CONSTRAINT "sales_itbis" CHECK ("sales"."itbis_minor" >= 0 and "sales"."itbis_minor" < "sales"."total_minor" and ("sales"."itbis_minor" = 0 or "sales"."itbis_rule_set_id" is not null));--> statement-breakpoint
ALTER TABLE "supplier_bill_lines" ADD CONSTRAINT "supplier_bill_lines_itbis" CHECK (("supplier_bill_lines"."itbis_treatment" is null or "supplier_bill_lines"."itbis_treatment" in ('general', 'reduced', 'exempt', 'zero')) and coalesce("supplier_bill_lines"."itbis_treatment" in ('general', 'reduced'), false) = ("supplier_bill_lines"."itbis_bp" is not null) and ("supplier_bill_lines"."itbis_bp" is not null or "supplier_bill_lines"."itbis_minor" = 0) and "supplier_bill_lines"."itbis_minor" >= 0);--> statement-breakpoint
ALTER TABLE "supplier_bills" ADD CONSTRAINT "supplier_bills_itbis" CHECK ("supplier_bills"."itbis_minor" >= 0 and "supplier_bills"."itbis_minor" < "supplier_bills"."total_minor" and ("supplier_bills"."itbis_minor" = 0 or "supplier_bills"."itbis_rule_set_id" is not null));--> statement-breakpoint
-- Hand-written: every business already in the books gets the two ITBIS accounts the template now includes,
-- at the first free code from the template's (the template key is how sales and bills find them).
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, visibility, owner_user_id, currency, created_at)
SELECT s.id, (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_' || t.type),
       (SELECT c::text FROM generate_series(t.code::int, t.code::int + 49) c
         WHERE NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.code = c::text) ORDER BY c LIMIT 1),
       t.type, t.key, false, 'space', s.owner_user_id, s.functional_currency, now()
FROM spaces s
CROSS JOIN (VALUES ('itbis_receivable', '1460', 'asset'), ('itbis_payable', '2500', 'liability')) AS t(key, code, type)
WHERE s.kind = 'business'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = t.key);
