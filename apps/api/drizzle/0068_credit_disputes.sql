CREATE TABLE "credit_dispute_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"dispute_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"kind" text NOT NULL,
	"occurred_on" date NOT NULL,
	"party" text,
	"summary" text NOT NULL,
	"expected_by" date,
	"document_id" uuid,
	"recorded_by" uuid NOT NULL,
	"recorded_at" timestamp with time zone NOT NULL,
	CONSTRAINT "credit_dispute_events_kind_known" CHECK ("credit_dispute_events"."kind" in ('opened', 'sent', 'received', 'evidence', 'note', 'outcome')),
	CONSTRAINT "credit_dispute_events_party_known" CHECK ("credit_dispute_events"."party" is null or "credit_dispute_events"."party" in ('me', 'bureau', 'lender', 'other')),
	CONSTRAINT "credit_dispute_events_expected_on_sent" CHECK ("credit_dispute_events"."expected_by" is null or ("credit_dispute_events"."kind" = 'sent' and "credit_dispute_events"."expected_by" >= "credit_dispute_events"."occurred_on")),
	CONSTRAINT "credit_dispute_events_evidence_has_file" CHECK (("credit_dispute_events"."kind" = 'evidence') = ("credit_dispute_events"."document_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "credit_disputes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"record_id" uuid,
	"lender" text NOT NULL,
	"bureau" text,
	"bureau_name" text,
	"claim_kind" text NOT NULL,
	"claim" text NOT NULL,
	"opened_on" date NOT NULL,
	"outcome" text,
	"outcome_on" date,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "credit_disputes_claim_known" CHECK ("credit_disputes"."claim_kind" in ('not_mine', 'wrong_balance', 'wrong_status', 'already_paid', 'duplicate', 'other')),
	CONSTRAINT "credit_disputes_outcome_known" CHECK ("credit_disputes"."outcome" is null or "credit_disputes"."outcome" in ('corrected', 'partly_corrected', 'rejected', 'withdrawn')),
	CONSTRAINT "credit_disputes_outcome_dated" CHECK (("credit_disputes"."outcome" is null) = ("credit_disputes"."outcome_on" is null)),
	CONSTRAINT "credit_disputes_outcome_after_opening" CHECK ("credit_disputes"."outcome_on" is null or "credit_disputes"."outcome_on" >= "credit_disputes"."opened_on")
);
--> statement-breakpoint
ALTER TABLE "credit_dispute_events" ADD CONSTRAINT "credit_dispute_events_dispute_id_credit_disputes_id_fk" FOREIGN KEY ("dispute_id") REFERENCES "public"."credit_disputes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_dispute_events" ADD CONSTRAINT "credit_dispute_events_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_dispute_events" ADD CONSTRAINT "credit_dispute_events_recorded_by_users_id_fk" FOREIGN KEY ("recorded_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_disputes" ADD CONSTRAINT "credit_disputes_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_disputes" ADD CONSTRAINT "credit_disputes_record_id_credit_records_id_fk" FOREIGN KEY ("record_id") REFERENCES "public"."credit_records"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_disputes" ADD CONSTRAINT "credit_disputes_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "credit_dispute_events_position" ON "credit_dispute_events" USING btree ("dispute_id","position");--> statement-breakpoint
CREATE INDEX "credit_disputes_space_idx" ON "credit_disputes" USING btree ("space_id","opened_on");--> statement-breakpoint
-- Hand-written: US-067 — disputes are in their space's audit trail.
SELECT ufe_audit_attach('credit_disputes', '', 'space_id', 'id');
--> statement-breakpoint
SELECT ufe_audit_attach('credit_dispute_events', '', 'space_id', 'dispute_id');
--> statement-breakpoint
-- FR-256: a dispute's timeline is its record — what happened is never rewritten (a purge alone may remove it).
CREATE TRIGGER credit_dispute_events_immutable BEFORE UPDATE OR DELETE ON credit_dispute_events FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
