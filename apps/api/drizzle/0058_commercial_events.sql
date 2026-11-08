CREATE TABLE "commercial_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"space_kind" text,
	"capability" text,
	"cadence" text,
	"method" text,
	"catalogue_version" integer,
	"at" timestamp with time zone NOT NULL,
	CONSTRAINT "commercial_events_kind_known" CHECK ("commercial_events"."kind" in ('price_page_view', 'paywall_hit', 'offer_view', 'checkout', 'conversion'))
);
--> statement-breakpoint
CREATE TABLE "promotions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"starts_on" date NOT NULL,
	"ends_on" date NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "commercial_events" ADD CONSTRAINT "commercial_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "commercial_events_kind_idx" ON "commercial_events" USING btree ("kind","at");--> statement-breakpoint
CREATE INDEX "commercial_events_user_idx" ON "commercial_events" USING btree ("user_id");--> statement-breakpoint
-- Hand-written: a promotion, once recorded, is history — what voided a cohort cannot be edited away.
CREATE TRIGGER promotions_immutable BEFORE UPDATE OR DELETE ON promotions FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
