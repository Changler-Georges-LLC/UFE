ALTER TABLE "subscriptions" ADD COLUMN "cancel_at" date;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "cancelled_at" timestamp with time zone;