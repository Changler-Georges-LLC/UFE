CREATE TABLE "figure_conflict_decisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"account_ref" text NOT NULL,
	"account_id" uuid NOT NULL,
	"provider_fact_id" uuid NOT NULL,
	"provider_amount_minor" bigint NOT NULL,
	"provider_label" text NOT NULL,
	"mine_amount_minor" bigint NOT NULL,
	"mine_label" text NOT NULL,
	"as_of" date NOT NULL,
	"decision" text NOT NULL,
	"note" text,
	"decided_by" uuid NOT NULL,
	"decided_at" timestamp with time zone NOT NULL,
	CONSTRAINT "figure_conflict_decisions_known" CHECK ("figure_conflict_decisions"."decision" in ('provider_correct', 'mine_correct')),
	CONSTRAINT "figure_conflict_decisions_labels" CHECK ("figure_conflict_decisions"."provider_label" in ('verified', 'stale') and "figure_conflict_decisions"."mine_label" = 'computed')
);
--> statement-breakpoint
CREATE TABLE "provider_account_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"account_ref" text NOT NULL,
	"account_id" uuid NOT NULL,
	"linked_by" uuid NOT NULL,
	"linked_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "connection_facts" ADD COLUMN "fingerprint" text;--> statement-breakpoint
ALTER TABLE "connection_facts" ADD COLUMN "duplicate_of" uuid;--> statement-breakpoint
ALTER TABLE "figure_conflict_decisions" ADD CONSTRAINT "figure_conflict_decisions_connection_id_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connections"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "figure_conflict_decisions" ADD CONSTRAINT "figure_conflict_decisions_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "figure_conflict_decisions" ADD CONSTRAINT "figure_conflict_decisions_provider_fact_id_connection_facts_id_fk" FOREIGN KEY ("provider_fact_id") REFERENCES "public"."connection_facts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "figure_conflict_decisions" ADD CONSTRAINT "figure_conflict_decisions_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_account_links" ADD CONSTRAINT "provider_account_links_connection_id_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connections"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_account_links" ADD CONSTRAINT "provider_account_links_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_account_links" ADD CONSTRAINT "provider_account_links_linked_by_users_id_fk" FOREIGN KEY ("linked_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "figure_conflict_decisions_idx" ON "figure_conflict_decisions" USING btree ("connection_id","account_ref","decided_at");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_account_links_once" ON "provider_account_links" USING btree ("connection_id","account_ref");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_account_links_one_per_account" ON "provider_account_links" USING btree ("account_id");--> statement-breakpoint
ALTER TABLE "connection_facts" ADD CONSTRAINT "connection_facts_duplicate_of_connection_facts_id_fk" FOREIGN KEY ("duplicate_of") REFERENCES "public"."connection_facts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "connection_facts_fingerprint_idx" ON "connection_facts" USING btree ("space_id","fingerprint");--> statement-breakpoint
-- Hand-written: US-067 — links and decisions are in their space's audit trail.
SELECT ufe_audit_attach('provider_account_links', '', 'space_id', 'id');
--> statement-breakpoint
SELECT ufe_audit_attach('figure_conflict_decisions', '', 'space_id', 'id');
--> statement-breakpoint
-- FR-240: a decision, with the figures and labels it was made on, is never rewritten.
CREATE TRIGGER figure_conflict_decisions_immutable BEFORE UPDATE OR DELETE ON figure_conflict_decisions FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
