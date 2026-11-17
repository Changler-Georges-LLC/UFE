CREATE TABLE "rule_figures" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"rule_set_id" uuid NOT NULL,
	"domain" text NOT NULL,
	"day" date NOT NULL,
	"inputs" jsonb NOT NULL,
	"result" jsonb NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone NOT NULL,
	"idempotency_key" text,
	"corrects_id" uuid,
	"incident_id" uuid,
	CONSTRAINT "rule_figures_domain_known" CHECK ("rule_figures"."domain" in ('itbis', 'tss_contributions', 'isr_salaried')),
	CONSTRAINT "rule_figures_origin" CHECK (("rule_figures"."corrects_id" is null and "rule_figures"."incident_id" is null and "rule_figures"."created_by" is not null and "rule_figures"."idempotency_key" is not null) or ("rule_figures"."corrects_id" is not null and "rule_figures"."incident_id" is not null and "rule_figures"."created_by" is null and "rule_figures"."idempotency_key" is null))
);
--> statement-breakpoint
CREATE TABLE "rule_incidents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"rule_set_id" uuid NOT NULL,
	"defect" text NOT NULL,
	"opened_at" timestamp with time zone NOT NULL,
	"assessed_at" timestamp with time zone,
	"assessment" text,
	"confirmed" boolean,
	"affected_figures" integer,
	"affected_spaces" integer,
	"notified_at" timestamp with time zone,
	"notified_people" integer,
	"corrected_at" timestamp with time zone,
	"correction_set_id" uuid,
	"corrected_figures" integer,
	"reviewed_at" timestamp with time zone,
	"review" text,
	CONSTRAINT "rule_incidents_defect" CHECK (char_length(btrim("rule_incidents"."defect")) >= 20),
	CONSTRAINT "rule_incidents_assessed" CHECK (("rule_incidents"."assessed_at" is null) = ("rule_incidents"."assessment" is null) and ("rule_incidents"."assessed_at" is null) = ("rule_incidents"."confirmed" is null)),
	CONSTRAINT "rule_incidents_notified" CHECK ("rule_incidents"."notified_at" is null or ("rule_incidents"."confirmed" and "rule_incidents"."assessed_at" <= "rule_incidents"."notified_at")),
	CONSTRAINT "rule_incidents_corrected" CHECK (("rule_incidents"."corrected_at" is null) = ("rule_incidents"."correction_set_id" is null) and ("rule_incidents"."corrected_at" is null or ("rule_incidents"."notified_at" is not null and "rule_incidents"."notified_at" <= "rule_incidents"."corrected_at"))),
	CONSTRAINT "rule_incidents_reviewed" CHECK (("rule_incidents"."reviewed_at" is null) = ("rule_incidents"."review" is null) and ("rule_incidents"."reviewed_at" is null or "rule_incidents"."corrected_at" is not null or "rule_incidents"."confirmed" = false))
);
--> statement-breakpoint
ALTER TABLE "notification_preferences" DROP CONSTRAINT "notification_preferences_category_known";--> statement-breakpoint
ALTER TABLE "notification_preferences" DROP CONSTRAINT "notification_preferences_plan_on";--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_kind_known";--> statement-breakpoint
ALTER TABLE "rule_figures" ADD CONSTRAINT "rule_figures_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rule_figures" ADD CONSTRAINT "rule_figures_rule_set_id_rule_sets_id_fk" FOREIGN KEY ("rule_set_id") REFERENCES "public"."rule_sets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rule_figures" ADD CONSTRAINT "rule_figures_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rule_figures" ADD CONSTRAINT "rule_figures_corrects_id_rule_figures_id_fk" FOREIGN KEY ("corrects_id") REFERENCES "public"."rule_figures"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rule_figures" ADD CONSTRAINT "rule_figures_incident_id_rule_incidents_id_fk" FOREIGN KEY ("incident_id") REFERENCES "public"."rule_incidents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rule_incidents" ADD CONSTRAINT "rule_incidents_rule_set_id_rule_sets_id_fk" FOREIGN KEY ("rule_set_id") REFERENCES "public"."rule_sets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rule_incidents" ADD CONSTRAINT "rule_incidents_correction_set_id_rule_sets_id_fk" FOREIGN KEY ("correction_set_id") REFERENCES "public"."rule_sets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "rule_figures_space_idx" ON "rule_figures" USING btree ("space_id","created_at");--> statement-breakpoint
CREATE INDEX "rule_figures_set_idx" ON "rule_figures" USING btree ("rule_set_id");--> statement-breakpoint
CREATE UNIQUE INDEX "rule_figures_idempotency" ON "rule_figures" USING btree ("space_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "rule_figures_corrected_once" ON "rule_figures" USING btree ("corrects_id");--> statement-breakpoint
CREATE INDEX "rule_incidents_set_idx" ON "rule_incidents" USING btree ("rule_set_id","opened_at");--> statement-breakpoint
CREATE UNIQUE INDEX "rule_incidents_one_open" ON "rule_incidents" USING btree ("rule_set_id") WHERE "rule_incidents"."reviewed_at" is null;--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_category_known" CHECK ("notification_preferences"."category" in ('due', 'documents', 'plan', 'members', 'rules'));--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_plan_on" CHECK (not ("notification_preferences"."category" in ('plan', 'rules') and "notification_preferences"."mode" = 'off'));--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_kind_known" CHECK ("notifications"."kind" in ('obligation_due', 'promise_due', 'document_expiring', 'trial_ending', 'charge_failed', 'member_joined', 'policy_renewing', 'review_raised', 'rule_defect', 'rule_corrected', 'digest'));--> statement-breakpoint
-- Hand-written: FR-222 — a posted figure is never changed; a correction is a new row that corrects it.
CREATE TRIGGER rule_figures_immutable BEFORE UPDATE OR DELETE ON rule_figures FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
-- FR-223: no new figure from a rule set that is not in force, or that is contained while a defect is handled.
CREATE FUNCTION ufe_guard_rule_figure() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  set_status text;
  set_domain text;
BEGIN
  SELECT status, domain INTO set_status, set_domain FROM rule_sets WHERE id = NEW.rule_set_id;
  IF set_status <> 'active' OR set_domain <> NEW.domain THEN
    RAISE EXCEPTION 'a figure is drawn from a rule set of its domain that is in force' USING ERRCODE = 'UF025';
  END IF;
  IF NEW.corrects_id IS NULL AND EXISTS (SELECT 1 FROM rule_incidents i WHERE i.rule_set_id = NEW.rule_set_id AND i.reviewed_at IS NULL AND i.confirmed IS DISTINCT FROM false) THEN
    RAISE EXCEPTION 'the rule set is contained while a defect is handled' USING ERRCODE = 'UF025';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER rule_figures_guard BEFORE INSERT ON rule_figures FOR EACH ROW EXECUTE FUNCTION ufe_guard_rule_figure();
--> statement-breakpoint
SELECT ufe_audit_attach('rule_figures', '', 'space_id', 'id');
--> statement-breakpoint
-- FR-224: the protocol's record is kept as it happened — each step is written once, and nothing is deleted.
CREATE FUNCTION ufe_guard_rule_incident() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'an incident is part of the record and is not deleted' USING ERRCODE = 'UF025';
  END IF;
  IF NEW.rule_set_id IS DISTINCT FROM OLD.rule_set_id OR NEW.defect IS DISTINCT FROM OLD.defect OR NEW.opened_at IS DISTINCT FROM OLD.opened_at
     OR (OLD.assessed_at IS NOT NULL AND (NEW.assessed_at, NEW.assessment, NEW.confirmed, NEW.affected_figures, NEW.affected_spaces) IS DISTINCT FROM (OLD.assessed_at, OLD.assessment, OLD.confirmed, OLD.affected_figures, OLD.affected_spaces))
     OR (OLD.notified_at IS NOT NULL AND (NEW.notified_at, NEW.notified_people) IS DISTINCT FROM (OLD.notified_at, OLD.notified_people))
     OR (OLD.corrected_at IS NOT NULL AND (NEW.corrected_at, NEW.correction_set_id, NEW.corrected_figures) IS DISTINCT FROM (OLD.corrected_at, OLD.correction_set_id, OLD.corrected_figures))
     OR (OLD.reviewed_at IS NOT NULL) THEN
    RAISE EXCEPTION 'a step of the protocol, once recorded, does not change' USING ERRCODE = 'UF025';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER rule_incidents_guard BEFORE UPDATE OR DELETE ON rule_incidents FOR EACH ROW EXECUTE FUNCTION ufe_guard_rule_incident();
