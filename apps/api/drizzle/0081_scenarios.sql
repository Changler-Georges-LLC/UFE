CREATE TABLE "scenario_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"scenario_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"as_of" date NOT NULL,
	"months" jsonb NOT NULL,
	"start_cash_minor" bigint NOT NULL,
	"overrides" jsonb NOT NULL,
	"assumptions" jsonb NOT NULL,
	"series" jsonb NOT NULL,
	"baseline_series" jsonb NOT NULL,
	"note" text,
	"actor_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "scenario_versions_version_positive" CHECK ("scenario_versions"."version" >= 1),
	CONSTRAINT "scenario_versions_baseline" CHECK (jsonb_typeof("scenario_versions"."baseline_series") = 'array' and jsonb_array_length("scenario_versions"."baseline_series") = jsonb_array_length("scenario_versions"."series") and jsonb_array_length("scenario_versions"."series") = jsonb_array_length("scenario_versions"."months") and jsonb_array_length("scenario_versions"."months") between 1 and 12)
);
--> statement-breakpoint
CREATE TABLE "scenarios" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"name" text NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "scenarios_name" CHECK (length(btrim("scenarios"."name")) > 0)
);
--> statement-breakpoint
ALTER TABLE "scenario_versions" ADD CONSTRAINT "scenario_versions_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scenario_versions" ADD CONSTRAINT "scenario_versions_scenario_id_scenarios_id_fk" FOREIGN KEY ("scenario_id") REFERENCES "public"."scenarios"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scenario_versions" ADD CONSTRAINT "scenario_versions_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scenarios" ADD CONSTRAINT "scenarios_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scenarios" ADD CONSTRAINT "scenarios_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "scenario_versions_version" ON "scenario_versions" USING btree ("scenario_id","version");--> statement-breakpoint
CREATE INDEX "scenarios_space_idx" ON "scenarios" USING btree ("space_id");--> statement-breakpoint
-- FR-296: a saved version is a record of what was believed then — never changed or removed.
CREATE TRIGGER scenario_versions_immutable BEFORE UPDATE OR DELETE ON scenario_versions FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
SELECT ufe_audit_attach('scenarios', '', 'space_id', 'id');
--> statement-breakpoint
SELECT ufe_audit_attach('scenario_versions', '', 'space_id', 'scenario_id');
