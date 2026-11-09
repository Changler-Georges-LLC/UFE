-- US-107 / FR-237: each provider fact records until when it counts as current. Hand-edited from the
-- generated SQL so facts already held get their kind's window, counted from when they were fetched.
ALTER TABLE "connection_facts" ADD COLUMN "fresh_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "connection_facts" DISABLE TRIGGER "connection_facts_immutable";--> statement-breakpoint
UPDATE "connection_facts" SET "fresh_until" = "fetched_at" + CASE "scope"
  WHEN 'accounts' THEN interval '30 days'
  WHEN 'statements' THEN interval '45 days'
  ELSE interval '36 hours' END;--> statement-breakpoint
ALTER TABLE "connection_facts" ENABLE TRIGGER "connection_facts_immutable";--> statement-breakpoint
ALTER TABLE "connection_facts" ALTER COLUMN "fresh_until" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "connection_facts" ADD CONSTRAINT "connection_facts_window_after_fetch" CHECK ("connection_facts"."fresh_until" > "connection_facts"."fetched_at");
