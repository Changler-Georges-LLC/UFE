ALTER TABLE "assets" ADD COLUMN "disposed_on" date;--> statement-breakpoint
ALTER TABLE "assets" ADD COLUMN "disposal_note" text;--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_disposal_note_needs_disposal" CHECK ("assets"."disposal_note" is null or "assets"."disposed_on" is not null);--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_disposed_after_acquired" CHECK ("assets"."disposed_on" is null or "assets"."disposed_on" >= "assets"."acquired_on");