CREATE TABLE "employee_terms" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"effective_from" date NOT NULL,
	"monthly_salary_minor" bigint NOT NULL,
	"frequency" text NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "employee_terms_salary" CHECK ("employee_terms"."monthly_salary_minor" > 0),
	CONSTRAINT "employee_terms_frequency" CHECK ("employee_terms"."frequency" in ('monthly', 'twice_monthly'))
);
--> statement-breakpoint
CREATE TABLE "employees" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"name" text NOT NULL,
	"tax_id" text,
	"started_on" date NOT NULL,
	"ended_on" date,
	"actor_user_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "employees_name" CHECK (length(btrim("employees"."name")) > 0),
	CONSTRAINT "employees_tax_id" CHECK ("employees"."tax_id" is null or "employees"."tax_id" ~ '^[0-9]{11}$'),
	CONSTRAINT "employees_dates" CHECK ("employees"."ended_on" is null or "employees"."ended_on" >= "employees"."started_on")
);
--> statement-breakpoint
CREATE TABLE "payroll_payslips" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"terms_id" uuid NOT NULL,
	"gross_minor" bigint NOT NULL,
	"sfs_employee_minor" bigint NOT NULL,
	"afp_employee_minor" bigint NOT NULL,
	"isr_minor" bigint NOT NULL,
	"net_minor" bigint NOT NULL,
	"sfs_employer_minor" bigint NOT NULL,
	"afp_employer_minor" bigint NOT NULL,
	"tss_rule_set_id" uuid NOT NULL,
	"isr_rule_set_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "payroll_payslips_net" CHECK ("payroll_payslips"."net_minor" = "payroll_payslips"."gross_minor" - "payroll_payslips"."sfs_employee_minor" - "payroll_payslips"."afp_employee_minor" - "payroll_payslips"."isr_minor"),
	CONSTRAINT "payroll_payslips_positive" CHECK ("payroll_payslips"."gross_minor" > 0 and "payroll_payslips"."sfs_employee_minor" >= 0 and "payroll_payslips"."afp_employee_minor" >= 0 and "payroll_payslips"."isr_minor" >= 0 and "payroll_payslips"."sfs_employer_minor" >= 0 and "payroll_payslips"."afp_employer_minor" >= 0)
);
--> statement-breakpoint
CREATE TABLE "payroll_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"period" text NOT NULL,
	"frequency" text NOT NULL,
	"part" integer NOT NULL,
	"pay_date" date NOT NULL,
	"status" text NOT NULL,
	"tss_rule_set_id" uuid NOT NULL,
	"isr_rule_set_id" uuid NOT NULL,
	"gross_minor" bigint NOT NULL,
	"employee_deductions_minor" bigint NOT NULL,
	"net_minor" bigint NOT NULL,
	"employer_contributions_minor" bigint NOT NULL,
	"entry_id" uuid,
	"actor_user_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"finalised_at" timestamp with time zone,
	CONSTRAINT "payroll_runs_period" CHECK ("payroll_runs"."period" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
	CONSTRAINT "payroll_runs_part" CHECK (("payroll_runs"."frequency" = 'monthly' and "payroll_runs"."part" = 0) or ("payroll_runs"."frequency" = 'twice_monthly' and "payroll_runs"."part" in (1, 2))),
	CONSTRAINT "payroll_runs_status" CHECK ("payroll_runs"."status" in ('draft', 'finalised')),
	CONSTRAINT "payroll_runs_net" CHECK ("payroll_runs"."net_minor" = "payroll_runs"."gross_minor" - "payroll_runs"."employee_deductions_minor"),
	CONSTRAINT "payroll_runs_posted" CHECK (("payroll_runs"."status" = 'finalised') = ("payroll_runs"."entry_id" is not null and "payroll_runs"."finalised_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "employee_terms" ADD CONSTRAINT "employee_terms_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_terms" ADD CONSTRAINT "employee_terms_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_terms" ADD CONSTRAINT "employee_terms_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employees" ADD CONSTRAINT "employees_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employees" ADD CONSTRAINT "employees_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_payslips" ADD CONSTRAINT "payroll_payslips_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_payslips" ADD CONSTRAINT "payroll_payslips_run_id_payroll_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."payroll_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_payslips" ADD CONSTRAINT "payroll_payslips_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_payslips" ADD CONSTRAINT "payroll_payslips_terms_id_employee_terms_id_fk" FOREIGN KEY ("terms_id") REFERENCES "public"."employee_terms"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_payslips" ADD CONSTRAINT "payroll_payslips_tss_rule_set_id_rule_sets_id_fk" FOREIGN KEY ("tss_rule_set_id") REFERENCES "public"."rule_sets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_payslips" ADD CONSTRAINT "payroll_payslips_isr_rule_set_id_rule_sets_id_fk" FOREIGN KEY ("isr_rule_set_id") REFERENCES "public"."rule_sets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_tss_rule_set_id_rule_sets_id_fk" FOREIGN KEY ("tss_rule_set_id") REFERENCES "public"."rule_sets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_isr_rule_set_id_rule_sets_id_fk" FOREIGN KEY ("isr_rule_set_id") REFERENCES "public"."rule_sets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_entry_id_journal_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "employee_terms_once_a_day" ON "employee_terms" USING btree ("employee_id","effective_from");--> statement-breakpoint
CREATE UNIQUE INDEX "employees_idempotency" ON "employees" USING btree ("space_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "payroll_payslips_once" ON "payroll_payslips" USING btree ("run_id","employee_id");--> statement-breakpoint
CREATE INDEX "payroll_payslips_employee_idx" ON "payroll_payslips" USING btree ("employee_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payroll_runs_idempotency" ON "payroll_runs" USING btree ("space_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "payroll_runs_once" ON "payroll_runs" USING btree ("space_id","period","part");--> statement-breakpoint
-- Hand-written: FR-217 — pay terms are history; a change is a new row from its date.
CREATE TRIGGER employee_terms_immutable BEFORE UPDATE OR DELETE ON employee_terms FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
-- An employee is never deleted, and only ends: who they were stays as it was.
CREATE FUNCTION ufe_guard_employee() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'an employee is part of the payroll history and is not deleted' USING ERRCODE = 'UF026';
  END IF;
  IF (NEW.space_id, NEW.name, NEW.tax_id, NEW.started_on, NEW.created_at) IS DISTINCT FROM (OLD.space_id, OLD.name, OLD.tax_id, OLD.started_on, OLD.created_at)
     OR (OLD.ended_on IS NOT NULL AND NEW.ended_on IS DISTINCT FROM OLD.ended_on) THEN
    RAISE EXCEPTION 'an employee only ends, once' USING ERRCODE = 'UF026';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER employees_guard BEFORE UPDATE OR DELETE ON employees FOR EACH ROW EXECUTE FUNCTION ufe_guard_employee();
--> statement-breakpoint
-- FR-216 / AC-20.3: a run is finalised only if its totals are the sum of its payslips; once finalised, nothing in it changes.
CREATE FUNCTION ufe_guard_payroll_run() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  s record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'finalised' THEN RAISE EXCEPTION 'a finalised payroll run is history' USING ERRCODE = 'UF026'; END IF;
    RETURN OLD;
  END IF;
  IF OLD.status = 'finalised' THEN
    RAISE EXCEPTION 'a finalised payroll run is history' USING ERRCODE = 'UF026';
  END IF;
  IF NEW.status = 'finalised' THEN
    SELECT coalesce(sum(gross_minor), 0) AS gross, coalesce(sum(sfs_employee_minor + afp_employee_minor + isr_minor), 0) AS deducted,
           coalesce(sum(net_minor), 0) AS net, coalesce(sum(sfs_employer_minor + afp_employer_minor), 0) AS employer, count(*) AS n
      INTO s FROM payroll_payslips WHERE run_id = NEW.id;
    IF s.n = 0 OR (s.gross, s.deducted, s.net, s.employer) IS DISTINCT FROM (NEW.gross_minor, NEW.employee_deductions_minor, NEW.net_minor, NEW.employer_contributions_minor) THEN
      RAISE EXCEPTION 'payroll run % does not equal the sum of its payslips', NEW.id USING ERRCODE = 'UF026';
    END IF;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER payroll_runs_guard BEFORE UPDATE OR DELETE ON payroll_runs FOR EACH ROW EXECUTE FUNCTION ufe_guard_payroll_run();
--> statement-breakpoint
-- A payslip never changes; it leaves only with its draft run, and none joins a finalised one.
CREATE FUNCTION ufe_guard_payroll_payslip() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  run_status text;
BEGIN
  IF TG_OP = 'UPDATE' THEN RAISE EXCEPTION 'a payslip is kept as computed' USING ERRCODE = 'UF026'; END IF;
  SELECT status INTO run_status FROM payroll_runs WHERE id = coalesce(NEW.run_id, OLD.run_id);
  IF run_status = 'finalised' THEN RAISE EXCEPTION 'a finalised payroll run is history' USING ERRCODE = 'UF026'; END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER payroll_payslips_guard BEFORE INSERT OR UPDATE OR DELETE ON payroll_payslips FOR EACH ROW EXECUTE FUNCTION ufe_guard_payroll_payslip();
--> statement-breakpoint
SELECT ufe_audit_attach('employees', '', 'space_id', 'id');
--> statement-breakpoint
SELECT ufe_audit_attach('employee_terms', '', 'space_id', 'id');
--> statement-breakpoint
SELECT ufe_audit_attach('payroll_runs', '', 'space_id', 'id');
--> statement-breakpoint
SELECT ufe_audit_attach('payroll_payslips', '', 'space_id', 'id');
--> statement-breakpoint
-- Every business already in the books gets the payroll accounts the template now includes.
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, visibility, owner_user_id, currency, created_at)
SELECT s.id, (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_' || t.type),
       (SELECT c::text FROM generate_series(t.code::int, t.code::int + 49) c
         WHERE NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.code = c::text) ORDER BY c LIMIT 1),
       t.type, t.key, false, 'space', s.owner_user_id, s.functional_currency, now()
FROM spaces s
CROSS JOIN (VALUES ('employer_contributions', '5410', 'expense'), ('tss_payable', '2600', 'liability'), ('isr_withheld_payable', '2610', 'liability'), ('wages_payable', '2620', 'liability')) AS t(key, code, type)
WHERE s.kind = 'business'
  AND NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = t.key);
