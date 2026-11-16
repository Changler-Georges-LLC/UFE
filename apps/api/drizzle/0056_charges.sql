CREATE TABLE "charges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"subscription_id" uuid NOT NULL,
	"period_start" date NOT NULL,
	"period_end" date NOT NULL,
	"due_on" date NOT NULL,
	"amount_minor" bigint NOT NULL,
	"currency" text NOT NULL,
	"prorated" boolean NOT NULL,
	"status" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"provider" text NOT NULL,
	"provider_ref" text,
	"failure_reason" text,
	"created_at" timestamp with time zone NOT NULL,
	"settled_at" timestamp with time zone,
	CONSTRAINT "charges_status_known" CHECK ("charges"."status" in ('pending', 'succeeded', 'failed')),
	CONSTRAINT "charges_positive" CHECK ("charges"."amount_minor" > 0)
);
--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "anchor" text;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "starts_on" date;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "mandate" jsonb;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "paid_through" date;--> statement-breakpoint
ALTER TABLE "charges" ADD CONSTRAINT "charges_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "charges" ADD CONSTRAINT "charges_subscription_id_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."subscriptions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "charges_one_per_period" ON "charges" USING btree ("subscription_id","period_start");--> statement-breakpoint
CREATE UNIQUE INDEX "charges_idempotency_key" ON "charges" USING btree ("idempotency_key");--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_anchor_known" CHECK ("subscriptions"."anchor" is null or "subscriptions"."anchor" in ('payday', 'start'));--> statement-breakpoint
-- Hand-written: US-067 — charges are in their space's audit trail.
SELECT ufe_audit_attach('charges', '', 'space_id', 'id');
