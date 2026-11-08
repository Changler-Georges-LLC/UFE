CREATE TABLE "checkout_offers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"catalogue_version" integer NOT NULL,
	"plan" text NOT NULL,
	"cadence" text NOT NULL,
	"method" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	"currency" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "subscriptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"offer_id" uuid NOT NULL,
	"plan" text NOT NULL,
	"cadence" text NOT NULL,
	"method" text NOT NULL,
	"catalogue_version" integer NOT NULL,
	"amount_minor" bigint NOT NULL,
	"currency" text NOT NULL,
	"status" text NOT NULL,
	"consent" jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "subscriptions_status_known" CHECK ("subscriptions"."status" in ('awaiting_payment', 'active', 'past_due', 'cancelled', 'ended')),
	CONSTRAINT "subscriptions_method_known" CHECK ("subscriptions"."method" in ('card', 'transfer')),
	CONSTRAINT "subscriptions_biweekly_card_only" CHECK ("subscriptions"."cadence" <> 'quincenal' or "subscriptions"."method" = 'card')
);
--> statement-breakpoint
ALTER TABLE "checkout_offers" ADD CONSTRAINT "checkout_offers_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkout_offers" ADD CONSTRAINT "checkout_offers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkout_offers" ADD CONSTRAINT "checkout_offers_catalogue_version_plan_catalogues_version_fk" FOREIGN KEY ("catalogue_version") REFERENCES "public"."plan_catalogues"("version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_offer_id_checkout_offers_id_fk" FOREIGN KEY ("offer_id") REFERENCES "public"."checkout_offers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "checkout_offers_space_idx" ON "checkout_offers" USING btree ("space_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "subscriptions_one_open" ON "subscriptions" USING btree ("space_id") WHERE "subscriptions"."status" in ('awaiting_payment', 'active', 'past_due');--> statement-breakpoint
-- Hand-written: US-067 — offers and subscriptions are in their space's audit trail like everything else.
SELECT ufe_audit_attach('checkout_offers', '', 'space_id', 'id');
--> statement-breakpoint
SELECT ufe_audit_attach('subscriptions', '', 'space_id', 'id');
--> statement-breakpoint
-- What was shown is never rewritten.
CREATE TRIGGER checkout_offers_immutable BEFORE UPDATE OR DELETE ON checkout_offers FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
