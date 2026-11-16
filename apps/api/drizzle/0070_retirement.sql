CREATE TABLE "retirement_balances" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"fund" text NOT NULL,
	"as_of" date NOT NULL,
	"currency" text NOT NULL,
	"balance_minor" bigint NOT NULL,
	"source" text NOT NULL,
	"statement_on" date,
	"recorded_by" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "retirement_balances_source_known" CHECK ("retirement_balances"."source" in ('user_reported', 'statement')),
	CONSTRAINT "retirement_balances_statement_dated" CHECK (("retirement_balances"."source" = 'statement') = ("retirement_balances"."statement_on" is not null)),
	CONSTRAINT "retirement_balances_amount" CHECK ("retirement_balances"."balance_minor" >= 0)
);
--> statement-breakpoint
CREATE TABLE "retirement_contributions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"period" text NOT NULL,
	"employer" text NOT NULL,
	"currency" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	"salary_minor" bigint,
	"source" text NOT NULL,
	"statement_on" date,
	"recorded_by" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "retirement_contributions_period" CHECK ("retirement_contributions"."period" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
	CONSTRAINT "retirement_contributions_source_known" CHECK ("retirement_contributions"."source" in ('user_reported', 'statement')),
	CONSTRAINT "retirement_contributions_statement_dated" CHECK (("retirement_contributions"."source" = 'statement') = ("retirement_contributions"."statement_on" is not null)),
	CONSTRAINT "retirement_contributions_amounts" CHECK ("retirement_contributions"."amount_minor" > 0 and coalesce("retirement_contributions"."salary_minor", 0) >= 0)
);
--> statement-breakpoint
CREATE TABLE "retirement_gap_answers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"period" text NOT NULL,
	"answer" text NOT NULL,
	"note" text,
	"answered_by" uuid NOT NULL,
	"answered_at" timestamp with time zone NOT NULL,
	CONSTRAINT "retirement_gap_answers_period" CHECK ("retirement_gap_answers"."period" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
	CONSTRAINT "retirement_gap_answers_known" CHECK ("retirement_gap_answers"."answer" in ('not_employed', 'employer_did_not_report', 'not_recorded_yet', 'other'))
);
--> statement-breakpoint
ALTER TABLE "retirement_balances" ADD CONSTRAINT "retirement_balances_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "retirement_balances" ADD CONSTRAINT "retirement_balances_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "retirement_contributions" ADD CONSTRAINT "retirement_contributions_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "retirement_contributions" ADD CONSTRAINT "retirement_contributions_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "retirement_gap_answers" ADD CONSTRAINT "retirement_gap_answers_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "retirement_gap_answers" ADD CONSTRAINT "retirement_gap_answers_answered_by_users_id_fk" FOREIGN KEY ("answered_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "retirement_balances_space_idx" ON "retirement_balances" USING btree ("space_id","as_of");--> statement-breakpoint
CREATE INDEX "retirement_contributions_space_idx" ON "retirement_contributions" USING btree ("space_id","period");--> statement-breakpoint
CREATE UNIQUE INDEX "retirement_gap_answers_once" ON "retirement_gap_answers" USING btree ("space_id","period");--> statement-breakpoint
-- Hand-written: US-067 — retirement records are in their space's audit trail.
SELECT ufe_audit_attach('retirement_contributions', '', 'space_id', 'id');
--> statement-breakpoint
SELECT ufe_audit_attach('retirement_balances', '', 'space_id', 'id');
--> statement-breakpoint
SELECT ufe_audit_attach('retirement_gap_answers', '', 'space_id', 'id');
