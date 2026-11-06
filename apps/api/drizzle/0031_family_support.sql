ALTER TABLE "obligations" DROP CONSTRAINT "obligations_kind_known";--> statement-breakpoint
ALTER TABLE "obligations" ADD COLUMN "destination_country" text;--> statement-breakpoint
ALTER TABLE "obligations" ADD CONSTRAINT "obligations_country_iso" CHECK ("obligations"."destination_country" is null or "obligations"."destination_country" ~ '^[A-Z]{2}$');--> statement-breakpoint
ALTER TABLE "obligations" ADD CONSTRAINT "obligations_country_only_support" CHECK ("obligations"."destination_country" is null or "obligations"."kind" = 'family_support');--> statement-breakpoint
ALTER TABLE "obligations" ADD CONSTRAINT "obligations_kind_known" CHECK ("obligations"."kind" in ('one_off', 'recurring_bill', 'subscription', 'instalment_plan', 'informal', 'family_support'));