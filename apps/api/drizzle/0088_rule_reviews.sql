CREATE TABLE "rule_reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"rule_set_id" uuid NOT NULL,
	"reviewer_name" text NOT NULL,
	"reviewer_credential" text NOT NULL,
	"scope" text NOT NULL,
	"fact_keys" text[] NOT NULL,
	"reviewed_on" date NOT NULL,
	"review_due_on" date NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "rule_reviews_named" CHECK (btrim("rule_reviews"."reviewer_name") <> '' and btrim("rule_reviews"."reviewer_credential") <> ''),
	CONSTRAINT "rule_reviews_scope" CHECK (char_length(btrim("rule_reviews"."scope")) >= 20),
	CONSTRAINT "rule_reviews_facts" CHECK (cardinality("rule_reviews"."fact_keys") > 0),
	CONSTRAINT "rule_reviews_due" CHECK ("rule_reviews"."review_due_on" > "rule_reviews"."reviewed_on")
);
--> statement-breakpoint
ALTER TABLE "rule_reviews" ADD CONSTRAINT "rule_reviews_rule_set_id_rule_sets_id_fk" FOREIGN KEY ("rule_set_id") REFERENCES "public"."rule_sets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "rule_reviews_set_idx" ON "rule_reviews" USING btree ("rule_set_id","reviewed_on");--> statement-breakpoint
-- Hand-written: a signature is history — never edited, never deleted.
CREATE FUNCTION ufe_guard_rule_review() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  set_status text;
  set_values jsonb;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'a signed review is history and does not change' USING ERRCODE = 'UF025';
  END IF;
  SELECT status, values INTO set_status, set_values FROM rule_sets WHERE id = NEW.rule_set_id;
  IF set_status <> 'active' THEN
    RAISE EXCEPTION 'only a rule set in force is signed' USING ERRCODE = 'UF025';
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(NEW.fact_keys) k WHERE NOT set_values ? k) THEN
    RAISE EXCEPTION 'a review covers figures of its rule set only' USING ERRCODE = 'UF025';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER rule_reviews_guard BEFORE INSERT OR UPDATE OR DELETE ON rule_reviews FOR EACH ROW EXECUTE FUNCTION ufe_guard_rule_review();
--> statement-breakpoint
-- The set's reviewer and review date move only with a signed review that covers every figure.
CREATE OR REPLACE FUNCTION ufe_guard_rule_set() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  uncited text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN
      RAISE EXCEPTION 'a rule set that was in force is history and cannot be deleted' USING ERRCODE = 'UF025';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status = 'withdrawn' THEN
    RAISE EXCEPTION 'a withdrawn rule set is final' USING ERRCODE = 'UF025';
  END IF;
  IF NOT ((OLD.status = 'draft' AND NEW.status IN ('draft', 'active'))
       OR (OLD.status = 'active' AND NEW.status IN ('active', 'superseded', 'withdrawn'))
       OR (OLD.status = 'superseded' AND NEW.status IN ('superseded', 'withdrawn'))) THEN
    RAISE EXCEPTION 'a rule set cannot go from % to %', OLD.status, NEW.status USING ERRCODE = 'UF025';
  END IF;
  IF OLD.status <> 'draft' AND (NEW.domain, NEW.version, NEW.title, NEW.effective_from, NEW.effective_to, NEW.values, NEW.limitations, NEW.created_at, NEW.activated_at)
     IS DISTINCT FROM (OLD.domain, OLD.version, OLD.title, OLD.effective_from, OLD.effective_to, OLD.values, OLD.limitations, OLD.created_at, OLD.activated_at) THEN
    RAISE EXCEPTION 'a rule set in force cannot be edited; publish a new version' USING ERRCODE = 'UF025';
  END IF;
  IF OLD.status <> 'draft' AND (NEW.reviewer_name, NEW.reviewed_on, NEW.review_due_on) IS DISTINCT FROM (OLD.reviewer_name, OLD.reviewed_on, OLD.review_due_on)
     AND NOT EXISTS (
       SELECT 1 FROM rule_reviews r
        WHERE r.rule_set_id = NEW.id AND r.reviewer_name = NEW.reviewer_name AND r.reviewed_on = NEW.reviewed_on AND r.review_due_on = NEW.review_due_on
          AND NOT EXISTS (SELECT 1 FROM jsonb_object_keys(NEW.values) k WHERE NOT k = ANY (r.fact_keys))) THEN
    RAISE EXCEPTION 'a rule set is signed only by a review that covers every figure' USING ERRCODE = 'UF025';
  END IF;
  IF OLD.status = 'draft' AND NEW.status = 'active' THEN
    SELECT string_agg(k, ', ') INTO uncited
      FROM jsonb_object_keys(NEW.values) AS k
     WHERE NOT EXISTS (SELECT 1 FROM rule_sources s WHERE s.rule_set_id = NEW.id AND s.fact_key = k);
    IF uncited IS NOT NULL THEN
      RAISE EXCEPTION 'every figure needs a source before the rule set is activated: %', uncited USING ERRCODE = 'UF025';
    END IF;
  END IF;
  RETURN NEW;
END $$;
