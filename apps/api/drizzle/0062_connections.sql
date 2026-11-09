CREATE TABLE "connection_credentials" (
	"connection_id" uuid PRIMARY KEY NOT NULL,
	"grant" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "connection_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"actor" text NOT NULL,
	"actor_user_id" uuid,
	"notice_version" text NOT NULL,
	"reason" text,
	"at" timestamp with time zone NOT NULL,
	CONSTRAINT "connection_events_kind_known" CHECK ("connection_events"."kind" in ('consented', 'revoked', 'suspended', 'reconsented')),
	CONSTRAINT "connection_events_actor_known" CHECK ("connection_events"."actor" in ('user', 'provider', 'platform')),
	CONSTRAINT "connection_events_user_acts_as_user" CHECK (("connection_events"."actor" = 'user') = ("connection_events"."actor_user_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"scopes" jsonb NOT NULL,
	"status" text NOT NULL,
	"notice_version" text NOT NULL,
	"consented_by" uuid NOT NULL,
	"consented_at" timestamp with time zone NOT NULL,
	"months" integer NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "connections_status_known" CHECK ("connections"."status" in ('active', 'suspended', 'revoked')),
	CONSTRAINT "connections_scoped" CHECK (jsonb_typeof("connections"."scopes") = 'array' and jsonb_array_length("connections"."scopes") > 0),
	CONSTRAINT "connections_months_known" CHECK ("connections"."months" in (1, 3, 6, 12)),
	CONSTRAINT "connections_expiry_after_consent" CHECK ("connections"."expires_at" > "connections"."consented_at")
);
--> statement-breakpoint
ALTER TABLE "connection_credentials" ADD CONSTRAINT "connection_credentials_connection_id_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connections"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connection_events" ADD CONSTRAINT "connection_events_connection_id_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connections"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connection_events" ADD CONSTRAINT "connection_events_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connections" ADD CONSTRAINT "connections_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connections" ADD CONSTRAINT "connections_consented_by_users_id_fk" FOREIGN KEY ("consented_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "connection_events_connection_idx" ON "connection_events" USING btree ("connection_id","at");--> statement-breakpoint
CREATE INDEX "connections_space_idx" ON "connections" USING btree ("space_id","created_at");--> statement-breakpoint
-- Hand-written: US-067 — connections and their events are in their space's audit trail.
SELECT ufe_audit_attach('connections', '', 'space_id', 'id');
--> statement-breakpoint
SELECT ufe_audit_attach('connection_events', '', 'space_id', 'connection_id');
--> statement-breakpoint
-- FR-234: what happened to a connection is never rewritten (a purge alone may remove it).
CREATE TRIGGER connection_events_immutable BEFORE UPDATE OR DELETE ON connection_events FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
