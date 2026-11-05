ALTER TABLE "goals" ADD COLUMN "kind" text DEFAULT 'custom' NOT NULL;--> statement-breakpoint
ALTER TABLE "goals" ADD COLUMN "months" integer;--> statement-breakpoint
ALTER TABLE "goals" ADD CONSTRAINT "goals_kind_known" CHECK ("goals"."kind" in ('custom', 'emergency_fund'));--> statement-breakpoint
ALTER TABLE "goals" ADD CONSTRAINT "goals_months_iff_emergency" CHECK (("goals"."kind" = 'emergency_fund') = ("goals"."months" is not null));--> statement-breakpoint
ALTER TABLE "goals" ADD CONSTRAINT "goals_months_range" CHECK ("goals"."months" is null or "goals"."months" between 1 and 24);