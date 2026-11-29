CREATE TABLE "connection_account_reads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"account_ref" text NOT NULL,
	"outcome" text NOT NULL,
	"reason" text,
	"at" timestamp with time zone NOT NULL,
	CONSTRAINT "connection_account_reads_outcome" CHECK ("connection_account_reads"."outcome" in ('read', 'unavailable') and ("connection_account_reads"."outcome" = 'unavailable') = ("connection_account_reads"."reason" is not null))
);
--> statement-breakpoint
ALTER TABLE "connections" ADD COLUMN "synced_through" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "connection_account_reads" ADD CONSTRAINT "connection_account_reads_connection_id_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connections"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "connection_account_reads_idx" ON "connection_account_reads" USING btree ("connection_id","account_ref","at");--> statement-breakpoint
-- Hand-written: FR-252 — how each account fared in each read is kept as it happened.
CREATE TRIGGER connection_account_reads_immutable BEFORE UPDATE OR DELETE ON connection_account_reads FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
SELECT ufe_audit_attach('connection_account_reads', '', 'space_id', 'id');
