CREATE TABLE "commitments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"description" text NOT NULL,
	"supplier_id" uuid,
	"amount_minor" bigint NOT NULL,
	"expected_on" date NOT NULL,
	"cost_centre_id" uuid,
	"project_id" uuid,
	"state" text DEFAULT 'open' NOT NULL,
	"bill_id" uuid,
	"closed_note" text,
	"closed_at" timestamp with time zone,
	"actor_user_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "commitments_state_known" CHECK ("commitments"."state" in ('open', 'billed', 'cancelled')),
	CONSTRAINT "commitments_amount" CHECK ("commitments"."amount_minor" > 0),
	CONSTRAINT "commitments_description" CHECK (length(btrim("commitments"."description")) > 0),
	CONSTRAINT "commitments_closed" CHECK (("commitments"."state" = 'open') = ("commitments"."closed_at" is null) and ("commitments"."bill_id" is null or "commitments"."state" = 'billed')),
	CONSTRAINT "commitments_somewhere" CHECK ("commitments"."cost_centre_id" is not null or "commitments"."project_id" is not null)
);
--> statement-breakpoint
CREATE TABLE "dimension_budgets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"value_id" uuid NOT NULL,
	"month" text NOT NULL,
	"expense_minor" bigint NOT NULL,
	"income_minor" bigint NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dimension_budgets_month_format" CHECK ("dimension_budgets"."month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
	CONSTRAINT "dimension_budgets_amounts" CHECK ("dimension_budgets"."expense_minor" >= 0 and "dimension_budgets"."income_minor" >= 0)
);
--> statement-breakpoint
CREATE TABLE "dimension_values" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"archived_at" timestamp with time zone,
	"actor_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dimension_values_kind_known" CHECK ("dimension_values"."kind" in ('cost_centre', 'project')),
	CONSTRAINT "dimension_values_name_present" CHECK (length(btrim("dimension_values"."name")) > 0)
);
--> statement-breakpoint
CREATE TABLE "line_dimensions" (
	"space_id" uuid NOT NULL,
	"line_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"value_id" uuid NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"assigned_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "line_dimensions_line_id_kind_pk" PRIMARY KEY("line_id","kind"),
	CONSTRAINT "line_dimensions_kind_known" CHECK ("line_dimensions"."kind" in ('cost_centre', 'project'))
);
--> statement-breakpoint
ALTER TABLE "commitments" ADD CONSTRAINT "commitments_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commitments" ADD CONSTRAINT "commitments_supplier_id_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."suppliers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commitments" ADD CONSTRAINT "commitments_cost_centre_id_dimension_values_id_fk" FOREIGN KEY ("cost_centre_id") REFERENCES "public"."dimension_values"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commitments" ADD CONSTRAINT "commitments_project_id_dimension_values_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."dimension_values"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commitments" ADD CONSTRAINT "commitments_bill_id_supplier_bills_id_fk" FOREIGN KEY ("bill_id") REFERENCES "public"."supplier_bills"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commitments" ADD CONSTRAINT "commitments_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dimension_budgets" ADD CONSTRAINT "dimension_budgets_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dimension_budgets" ADD CONSTRAINT "dimension_budgets_value_id_dimension_values_id_fk" FOREIGN KEY ("value_id") REFERENCES "public"."dimension_values"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dimension_budgets" ADD CONSTRAINT "dimension_budgets_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dimension_values" ADD CONSTRAINT "dimension_values_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dimension_values" ADD CONSTRAINT "dimension_values_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "line_dimensions" ADD CONSTRAINT "line_dimensions_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "line_dimensions" ADD CONSTRAINT "line_dimensions_value_id_dimension_values_id_fk" FOREIGN KEY ("value_id") REFERENCES "public"."dimension_values"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "line_dimensions" ADD CONSTRAINT "line_dimensions_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "commitments_idempotency_key" ON "commitments" USING btree ("space_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "dimension_budgets_month" ON "dimension_budgets" USING btree ("value_id","month");--> statement-breakpoint
CREATE UNIQUE INDEX "dimension_values_name" ON "dimension_values" USING btree ("space_id","kind",lower("name"));--> statement-breakpoint
CREATE INDEX "line_dimensions_value_idx" ON "line_dimensions" USING btree ("value_id");--> statement-breakpoint
-- FR-279: a tag is a value of this business, of the kind it is filed under, on an income or expense line of
-- this business's own entries. Balance-sheet lines are never tagged: a cost centre's figures are results.
CREATE FUNCTION ufe_line_dimension_valid() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_ok boolean;
BEGIN
  SELECT v.space_id = NEW.space_id AND v.kind = NEW.kind AND e.space_id = NEW.space_id AND a.type IN ('income', 'expense')
    INTO v_ok
    FROM dimension_values v, journal_lines l
    JOIN journal_entries e ON e.id = l.entry_id
    JOIN accounts a ON a.id = l.account_id
   WHERE v.id = NEW.value_id AND l.id = NEW.line_id;
  IF v_ok IS NOT TRUE THEN
    RAISE EXCEPTION 'line % cannot be put in % %', NEW.line_id, NEW.kind, NEW.value_id USING ERRCODE = 'UF021';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER line_dimensions_valid BEFORE INSERT OR UPDATE ON line_dimensions FOR EACH ROW EXECUTE FUNCTION ufe_line_dimension_valid();
--> statement-breakpoint
-- A commitment's cost centre and project are this business's, of the right kind.
CREATE FUNCTION ufe_commitment_dimensions_valid() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.cost_centre_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM dimension_values v WHERE v.id = NEW.cost_centre_id AND v.space_id = NEW.space_id AND v.kind = 'cost_centre')
     OR NEW.project_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM dimension_values v WHERE v.id = NEW.project_id AND v.space_id = NEW.space_id AND v.kind = 'project') THEN
    RAISE EXCEPTION 'commitment % names a cost centre or project that is not this business''s', NEW.id USING ERRCODE = 'UF021';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER commitments_dimensions_valid BEFORE INSERT OR UPDATE ON commitments FOR EACH ROW EXECUTE FUNCTION ufe_commitment_dimensions_valid();
--> statement-breakpoint
SELECT ufe_audit_attach('dimension_values', '', 'space_id', 'id');
--> statement-breakpoint
SELECT ufe_audit_attach('line_dimensions', '', 'space_id', 'line_id');
--> statement-breakpoint
SELECT ufe_audit_attach('dimension_budgets', '', 'space_id', 'value_id');
--> statement-breakpoint
SELECT ufe_audit_attach('commitments', '', 'space_id', 'id');
