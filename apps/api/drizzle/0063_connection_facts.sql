CREATE TABLE "connection_facts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"scope" text NOT NULL,
	"provider_ref" text NOT NULL,
	"payload" jsonb NOT NULL,
	"fetched_at" timestamp with time zone NOT NULL,
	CONSTRAINT "connection_facts_scope_known" CHECK ("connection_facts"."scope" in ('accounts', 'balances', 'transactions', 'statements'))
);
--> statement-breakpoint
ALTER TABLE "connections" ADD COLUMN "revoked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "connection_facts" ADD CONSTRAINT "connection_facts_connection_id_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connections"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "connection_facts_once" ON "connection_facts" USING btree ("connection_id","scope","provider_ref");--> statement-breakpoint
CREATE INDEX "connection_facts_space_idx" ON "connection_facts" USING btree ("space_id","fetched_at");--> statement-breakpoint
ALTER TABLE "connections" ADD CONSTRAINT "connections_revoked_dated" CHECK (("connections"."status" = 'revoked') = ("connections"."revoked_at" is not null));--> statement-breakpoint
-- Hand-written: US-067 — facts are in their space's audit trail.
SELECT ufe_audit_attach('connection_facts', '', 'space_id', 'id');
--> statement-breakpoint
-- What a provider supplied is never rewritten (a purge alone may remove it).
CREATE TRIGGER connection_facts_immutable BEFORE UPDATE OR DELETE ON connection_facts FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
