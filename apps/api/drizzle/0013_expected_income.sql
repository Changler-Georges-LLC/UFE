CREATE TABLE "expected_income" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"rule_id" uuid,
	"source" text NOT NULL,
	"due_on" date NOT NULL,
	"amount_minor" bigint NOT NULL,
	"category_account_id" uuid NOT NULL,
	"state" text NOT NULL,
	"skip_reason" text,
	"income_record_id" uuid,
	"settled_at" timestamp with time zone,
	"actor_user_id" uuid NOT NULL,
	"idempotency_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "expected_income_source_present" CHECK (length(btrim("expected_income"."source")) > 0),
	CONSTRAINT "expected_income_amount_positive" CHECK ("expected_income"."amount_minor" > 0),
	CONSTRAINT "expected_income_state_known" CHECK ("expected_income"."state" in ('expected', 'received', 'skipped')),
	CONSTRAINT "expected_income_rule_settled" CHECK ("expected_income"."rule_id" is null or "expected_income"."state" <> 'expected'),
	CONSTRAINT "expected_income_received_has_record" CHECK (("expected_income"."state" = 'received') = ("expected_income"."income_record_id" is not null)),
	CONSTRAINT "expected_income_skipped_has_reason" CHECK (("expected_income"."state" = 'skipped') = ("expected_income"."skip_reason" is not null)),
	CONSTRAINT "expected_income_settled_at" CHECK (("expected_income"."state" = 'expected') = ("expected_income"."settled_at" is null))
);
--> statement-breakpoint
CREATE TABLE "income_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"source" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	"cadence" text NOT NULL,
	"day_of_month" integer,
	"starts_on" date NOT NULL,
	"ends_on" date,
	"category_account_id" uuid NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "income_rules_source_present" CHECK (length(btrim("income_rules"."source")) > 0),
	CONSTRAINT "income_rules_amount_positive" CHECK ("income_rules"."amount_minor" > 0),
	CONSTRAINT "income_rules_cadence_known" CHECK ("income_rules"."cadence" in ('monthly', 'twice_monthly', 'biweekly')),
	CONSTRAINT "income_rules_day_iff_monthly" CHECK (("income_rules"."cadence" = 'monthly') = ("income_rules"."day_of_month" is not null) and ("income_rules"."day_of_month" is null or "income_rules"."day_of_month" between 1 and 31)),
	CONSTRAINT "income_rules_ends_after_start" CHECK ("income_rules"."ends_on" is null or "income_rules"."ends_on" >= "income_rules"."starts_on")
);
--> statement-breakpoint
ALTER TABLE "expected_income" ADD CONSTRAINT "expected_income_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expected_income" ADD CONSTRAINT "expected_income_rule_id_income_rules_id_fk" FOREIGN KEY ("rule_id") REFERENCES "public"."income_rules"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expected_income" ADD CONSTRAINT "expected_income_category_account_id_accounts_id_fk" FOREIGN KEY ("category_account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expected_income" ADD CONSTRAINT "expected_income_income_record_id_income_records_id_fk" FOREIGN KEY ("income_record_id") REFERENCES "public"."income_records"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expected_income" ADD CONSTRAINT "expected_income_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "income_rules" ADD CONSTRAINT "income_rules_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "income_rules" ADD CONSTRAINT "income_rules_category_account_id_accounts_id_fk" FOREIGN KEY ("category_account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "income_rules" ADD CONSTRAINT "income_rules_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "expected_income_idempotency_key" ON "expected_income" USING btree ("space_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "expected_income_rule_instance" ON "expected_income" USING btree ("rule_id","due_on");--> statement-breakpoint
CREATE UNIQUE INDEX "expected_income_record" ON "expected_income" USING btree ("income_record_id");--> statement-breakpoint
CREATE INDEX "expected_income_space_due_idx" ON "expected_income" USING btree ("space_id","due_on");--> statement-breakpoint
CREATE UNIQUE INDEX "income_rules_idempotency_key" ON "income_rules" USING btree ("space_id","idempotency_key");--> statement-breakpoint
-- Hand-written: once settled, an expectation is history; only an open one-off may become settled.
CREATE FUNCTION ufe_expected_income_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.state <> 'expected' THEN
    RAISE EXCEPTION 'expected income % is settled and cannot change', OLD.id USING ERRCODE = 'UF002';
  END IF;
  IF NEW.id <> OLD.id OR NEW.space_id <> OLD.space_id OR NEW.rule_id IS DISTINCT FROM OLD.rule_id
     OR NEW.due_on <> OLD.due_on OR NEW.amount_minor <> OLD.amount_minor OR NEW.source <> OLD.source THEN
    RAISE EXCEPTION 'expected income % can only be settled, not rewritten', OLD.id USING ERRCODE = 'UF002';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER expected_income_guard BEFORE UPDATE OR DELETE ON expected_income
  FOR EACH ROW EXECUTE FUNCTION ufe_expected_income_guard();
