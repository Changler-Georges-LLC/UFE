ALTER TABLE "stock_movements" DROP CONSTRAINT "stock_movements_kind_known";--> statement-breakpoint
ALTER TABLE "stock_movements" ADD COLUMN "reason" text;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_reason_known" CHECK ("stock_movements"."reason" is null or "stock_movements"."reason" in ('damaged', 'expired', 'theft', 'lost', 'own_use', 'count_correction', 'other'));--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_adjustment_reason" CHECK (("stock_movements"."kind" = 'adjustment') = ("stock_movements"."reason" is not null));--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_adjustment_value" CHECK ("stock_movements"."kind" <> 'adjustment' or ("stock_movements"."quantity_milli" > 0 and "stock_movements"."value_minor" > 0) or ("stock_movements"."quantity_milli" < 0 and "stock_movements"."value_minor" < 0));--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_kind_known" CHECK ("stock_movements"."kind" in ('purchase', 'sale', 'adjustment'));--> statement-breakpoint
-- US-048 / RCP-23: every business already in the books gets the shrinkage account the template now includes.
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, visibility, owner_user_id, currency, created_at)
SELECT s.id, (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_expense'), '5170', 'expense', 'inventory_shrinkage', false, 'space', s.owner_user_id, s.functional_currency, now()
FROM spaces s WHERE s.kind = 'business'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'inventory_shrinkage');
