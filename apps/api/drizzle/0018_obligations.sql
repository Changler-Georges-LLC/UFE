CREATE TABLE "obligation_instances" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"obligation_id" uuid NOT NULL,
	"due_on" date NOT NULL,
	"amended_amount_minor" bigint,
	"amended_due_on" date,
	"state" text NOT NULL,
	"provenance" text,
	"spend_id" uuid,
	"paid_on" date,
	"skip_reason" text,
	"note" text,
	"actor_user_id" uuid NOT NULL,
	"settled_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "obligation_instances_state_known" CHECK ("obligation_instances"."state" in ('open', 'paid', 'skipped')),
	CONSTRAINT "obligation_instances_amended_positive" CHECK ("obligation_instances"."amended_amount_minor" is null or "obligation_instances"."amended_amount_minor" > 0),
	CONSTRAINT "obligation_instances_paid_shape" CHECK (("obligation_instances"."state" = 'paid') = ("obligation_instances"."provenance" is not null and "obligation_instances"."paid_on" is not null)
          and ("obligation_instances"."provenance" is distinct from 'ledger' or "obligation_instances"."spend_id" is not null)
          and ("obligation_instances"."provenance" is distinct from 'user_reported' or "obligation_instances"."spend_id" is null)),
	CONSTRAINT "obligation_instances_provenance_known" CHECK ("obligation_instances"."provenance" is null or "obligation_instances"."provenance" in ('ledger', 'user_reported')),
	CONSTRAINT "obligation_instances_skip_reason" CHECK (("obligation_instances"."state" = 'skipped') = ("obligation_instances"."skip_reason" is not null)),
	CONSTRAINT "obligation_instances_settled_at" CHECK (("obligation_instances"."state" = 'open') = ("obligation_instances"."settled_at" is null))
);
--> statement-breakpoint
CREATE TABLE "obligations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"payee" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	"category_account_id" uuid NOT NULL,
	"cadence" text NOT NULL,
	"day_of_month" integer,
	"starts_on" date NOT NULL,
	"ends_on" date,
	"note" text,
	"actor_user_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "obligations_kind_known" CHECK ("obligations"."kind" in ('one_off', 'recurring_bill', 'subscription', 'instalment_plan', 'informal')),
	CONSTRAINT "obligations_cadence_known" CHECK ("obligations"."cadence" in ('once', 'monthly', 'twice_monthly', 'biweekly', 'yearly')),
	CONSTRAINT "obligations_once_iff_one_off" CHECK (("obligations"."kind" = 'one_off') = ("obligations"."cadence" = 'once')),
	CONSTRAINT "obligations_day_iff_monthly" CHECK (("obligations"."cadence" = 'monthly') = ("obligations"."day_of_month" is not null) and ("obligations"."day_of_month" is null or "obligations"."day_of_month" between 1 and 31)),
	CONSTRAINT "obligations_payee_present" CHECK (length(btrim("obligations"."payee")) > 0),
	CONSTRAINT "obligations_amount_positive" CHECK ("obligations"."amount_minor" > 0),
	CONSTRAINT "obligations_ends_after_start" CHECK ("obligations"."ends_on" is null or "obligations"."ends_on" >= "obligations"."starts_on")
);
--> statement-breakpoint
ALTER TABLE "obligation_instances" ADD CONSTRAINT "obligation_instances_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "obligation_instances" ADD CONSTRAINT "obligation_instances_obligation_id_obligations_id_fk" FOREIGN KEY ("obligation_id") REFERENCES "public"."obligations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "obligation_instances" ADD CONSTRAINT "obligation_instances_spend_id_spends_id_fk" FOREIGN KEY ("spend_id") REFERENCES "public"."spends"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "obligation_instances" ADD CONSTRAINT "obligation_instances_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "obligations" ADD CONSTRAINT "obligations_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "obligations" ADD CONSTRAINT "obligations_category_account_id_accounts_id_fk" FOREIGN KEY ("category_account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "obligations" ADD CONSTRAINT "obligations_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "obligation_instances_one_per_date" ON "obligation_instances" USING btree ("obligation_id","due_on");--> statement-breakpoint
CREATE UNIQUE INDEX "obligation_instances_spend" ON "obligation_instances" USING btree ("spend_id");--> statement-breakpoint
CREATE INDEX "obligation_instances_space_idx" ON "obligation_instances" USING btree ("space_id","due_on");--> statement-breakpoint
CREATE UNIQUE INDEX "obligations_idempotency_key" ON "obligations" USING btree ("space_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "obligations_space_idx" ON "obligations" USING btree ("space_id");--> statement-breakpoint
-- Hand-written: a settled instance is history (AC-05.5: a skip is never quietly turned into a payment).
CREATE FUNCTION ufe_obligation_instance_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.state <> 'open' THEN
    RAISE EXCEPTION 'obligation instance % is settled and cannot change', OLD.id USING ERRCODE = 'UF002';
  END IF;
  IF NEW.obligation_id <> OLD.obligation_id OR NEW.due_on <> OLD.due_on OR NEW.space_id <> OLD.space_id THEN
    RAISE EXCEPTION 'obligation instance % cannot move to another obligation or date', OLD.id USING ERRCODE = 'UF002';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER obligation_instances_guard BEFORE UPDATE OR DELETE ON obligation_instances
  FOR EACH ROW EXECUTE FUNCTION ufe_obligation_instance_guard();
