CREATE TABLE "insurance_claim_statuses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"claim_id" uuid NOT NULL,
	"status" text NOT NULL,
	"source" text NOT NULL,
	"reported_on" date NOT NULL,
	"note" text,
	"recorded_by" uuid,
	"recorded_at" timestamp with time zone NOT NULL,
	CONSTRAINT "insurance_claim_statuses_known" CHECK ("insurance_claim_statuses"."status" in ('filed', 'in_review', 'info_requested', 'approved', 'partially_approved', 'denied', 'paid', 'closed')),
	CONSTRAINT "insurance_claim_statuses_source_known" CHECK ("insurance_claim_statuses"."source" in ('insurer', 'user')),
	CONSTRAINT "insurance_claim_statuses_reporter" CHECK (("insurance_claim_statuses"."source" = 'user') = ("insurance_claim_statuses"."recorded_by" is not null))
);
--> statement-breakpoint
CREATE TABLE "insurance_claims" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"policy_id" uuid NOT NULL,
	"claim_number" text,
	"incident_on" date NOT NULL,
	"description" text NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "insurance_policies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"insurer" text NOT NULL,
	"policy_number" text,
	"kind" text NOT NULL,
	"insured" text NOT NULL,
	"coverage" text,
	"coverage_source" text DEFAULT 'user_entered' NOT NULL,
	"currency" text NOT NULL,
	"sum_insured_minor" bigint,
	"premium_minor" bigint,
	"premium_cadence" text,
	"ended_on" date,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "insurance_policies_kind_known" CHECK ("insurance_policies"."kind" in ('health', 'life', 'vehicle', 'home', 'business', 'travel', 'other')),
	CONSTRAINT "insurance_policies_source_known" CHECK ("insurance_policies"."coverage_source" in ('user_entered')),
	CONSTRAINT "insurance_policies_cadence_known" CHECK ("insurance_policies"."premium_cadence" is null or "insurance_policies"."premium_cadence" in ('monthly', 'quarterly', 'semiannual', 'annual', 'single')),
	CONSTRAINT "insurance_policies_amounts" CHECK (coalesce("insurance_policies"."sum_insured_minor", 0) >= 0 and coalesce("insurance_policies"."premium_minor", 0) >= 0)
);
--> statement-breakpoint
CREATE TABLE "insurance_policy_terms" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"policy_id" uuid NOT NULL,
	"starts_on" date NOT NULL,
	"ends_on" date NOT NULL,
	"recorded_by" uuid NOT NULL,
	"recorded_at" timestamp with time zone NOT NULL,
	CONSTRAINT "insurance_policy_terms_order" CHECK ("insurance_policy_terms"."ends_on" > "insurance_policy_terms"."starts_on")
);
--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_kind_known";--> statement-breakpoint
ALTER TABLE "insurance_claim_statuses" ADD CONSTRAINT "insurance_claim_statuses_claim_id_insurance_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "public"."insurance_claims"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "insurance_claim_statuses" ADD CONSTRAINT "insurance_claim_statuses_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "insurance_claims" ADD CONSTRAINT "insurance_claims_policy_id_insurance_policies_id_fk" FOREIGN KEY ("policy_id") REFERENCES "public"."insurance_policies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "insurance_claims" ADD CONSTRAINT "insurance_claims_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "insurance_policies" ADD CONSTRAINT "insurance_policies_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "insurance_policies" ADD CONSTRAINT "insurance_policies_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "insurance_policy_terms" ADD CONSTRAINT "insurance_policy_terms_policy_id_insurance_policies_id_fk" FOREIGN KEY ("policy_id") REFERENCES "public"."insurance_policies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "insurance_policy_terms" ADD CONSTRAINT "insurance_policy_terms_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "insurance_claim_statuses_claim_idx" ON "insurance_claim_statuses" USING btree ("claim_id","reported_on");--> statement-breakpoint
CREATE INDEX "insurance_claims_policy_idx" ON "insurance_claims" USING btree ("policy_id");--> statement-breakpoint
CREATE INDEX "insurance_policies_space_idx" ON "insurance_policies" USING btree ("space_id");--> statement-breakpoint
CREATE UNIQUE INDEX "insurance_policy_terms_once" ON "insurance_policy_terms" USING btree ("policy_id","starts_on");--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_kind_known" CHECK ("notifications"."kind" in ('obligation_due', 'promise_due', 'document_expiring', 'trial_ending', 'charge_failed', 'member_joined', 'policy_renewing', 'digest'));--> statement-breakpoint
-- Hand-written: US-067 — policies, terms, claims and statuses are in their space's audit trail.
SELECT ufe_audit_attach('insurance_policies', '', 'space_id', 'id');
--> statement-breakpoint
SELECT ufe_audit_attach('insurance_policy_terms', '', 'space_id', 'policy_id');
--> statement-breakpoint
SELECT ufe_audit_attach('insurance_claims', '', 'space_id', 'id');
--> statement-breakpoint
SELECT ufe_audit_attach('insurance_claim_statuses', '', 'space_id', 'claim_id');
--> statement-breakpoint
-- FR-259: a reported status is never rewritten — a change is a new report (a purge alone may remove it).
CREATE TRIGGER insurance_claim_statuses_immutable BEFORE UPDATE OR DELETE ON insurance_claim_statuses FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
