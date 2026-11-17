CREATE TABLE "payroll_recomputations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"payslip_id" uuid NOT NULL,
	"tss_rule_set_id" uuid NOT NULL,
	"isr_rule_set_id" uuid NOT NULL,
	"gross_minor" bigint NOT NULL,
	"sfs_employee_minor" bigint NOT NULL,
	"afp_employee_minor" bigint NOT NULL,
	"isr_minor" bigint NOT NULL,
	"net_minor" bigint NOT NULL,
	"sfs_employer_minor" bigint NOT NULL,
	"afp_employer_minor" bigint NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "payroll_recomputations_net" CHECK ("payroll_recomputations"."net_minor" = "payroll_recomputations"."gross_minor" - "payroll_recomputations"."sfs_employee_minor" - "payroll_recomputations"."afp_employee_minor" - "payroll_recomputations"."isr_minor")
);
--> statement-breakpoint
ALTER TABLE "payroll_recomputations" ADD CONSTRAINT "payroll_recomputations_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_recomputations" ADD CONSTRAINT "payroll_recomputations_payslip_id_payroll_payslips_id_fk" FOREIGN KEY ("payslip_id") REFERENCES "public"."payroll_payslips"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_recomputations" ADD CONSTRAINT "payroll_recomputations_tss_rule_set_id_rule_sets_id_fk" FOREIGN KEY ("tss_rule_set_id") REFERENCES "public"."rule_sets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_recomputations" ADD CONSTRAINT "payroll_recomputations_isr_rule_set_id_rule_sets_id_fk" FOREIGN KEY ("isr_rule_set_id") REFERENCES "public"."rule_sets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_recomputations" ADD CONSTRAINT "payroll_recomputations_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "payroll_recomputations_once" ON "payroll_recomputations" USING btree ("payslip_id","tss_rule_set_id","isr_rule_set_id");--> statement-breakpoint
-- Hand-written: FR-210 — a recomputation is a record, kept as made.
CREATE TRIGGER payroll_recomputations_immutable BEFORE UPDATE OR DELETE ON payroll_recomputations FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
SELECT ufe_audit_attach('payroll_recomputations', '', 'space_id', 'id');
