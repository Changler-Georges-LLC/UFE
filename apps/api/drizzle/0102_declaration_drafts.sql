CREATE TABLE "declaration_drafts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"obligation" text NOT NULL,
	"period" text NOT NULL,
	"profile_id" uuid NOT NULL,
	"itbis_rule_set_id" uuid NOT NULL,
	"deadlines_rule_set_id" uuid,
	"snapshot" jsonb NOT NULL,
	"idempotency_key" text NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "declaration_drafts_obligation" CHECK ("declaration_drafts"."obligation" in ('it1')),
	CONSTRAINT "declaration_drafts_period" CHECK ("declaration_drafts"."period" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$')
);
--> statement-breakpoint
ALTER TABLE "declaration_drafts" ADD CONSTRAINT "declaration_drafts_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "declaration_drafts" ADD CONSTRAINT "declaration_drafts_profile_id_tax_profiles_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."tax_profiles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "declaration_drafts" ADD CONSTRAINT "declaration_drafts_itbis_rule_set_id_rule_sets_id_fk" FOREIGN KEY ("itbis_rule_set_id") REFERENCES "public"."rule_sets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "declaration_drafts" ADD CONSTRAINT "declaration_drafts_deadlines_rule_set_id_rule_sets_id_fk" FOREIGN KEY ("deadlines_rule_set_id") REFERENCES "public"."rule_sets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "declaration_drafts" ADD CONSTRAINT "declaration_drafts_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "declaration_drafts_idempotency" ON "declaration_drafts" USING btree ("space_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "declaration_drafts_space_idx" ON "declaration_drafts" USING btree ("space_id","created_at");--> statement-breakpoint
-- Hand-written: FR-190 — a draft is kept as it was made; a new one is generated, never an edit.
CREATE TRIGGER declaration_drafts_immutable BEFORE UPDATE OR DELETE ON declaration_drafts FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
SELECT ufe_audit_attach('declaration_drafts', '', 'space_id', 'id');
