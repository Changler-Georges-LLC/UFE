CREATE TABLE "tax_claim_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"claim_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"state" text NOT NULL,
	"reported_on" date NOT NULL,
	"note" text,
	"reason" text,
	"dispute_route" text,
	"document_id" uuid,
	"actor_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "tax_claim_events_kind" CHECK ("tax_claim_events"."kind" in ('state', 'document')),
	CONSTRAINT "tax_claim_events_state" CHECK ("tax_claim_events"."state" in ('preparing', 'submitted', 'in_review', 'resolved', 'rejected')),
	CONSTRAINT "tax_claim_events_document" CHECK (("tax_claim_events"."kind" = 'document') = ("tax_claim_events"."document_id" is not null)),
	CONSTRAINT "tax_claim_events_rejection" CHECK (("tax_claim_events"."kind" = 'state' and "tax_claim_events"."state" = 'rejected') = ("tax_claim_events"."reason" is not null) and ("tax_claim_events"."dispute_route" is null or "tax_claim_events"."reason" is not null)),
	CONSTRAINT "tax_claim_events_texts" CHECK (("tax_claim_events"."note" is null or length(btrim("tax_claim_events"."note")) between 1 and 500) and ("tax_claim_events"."reason" is null or length(btrim("tax_claim_events"."reason")) between 1 and 500) and ("tax_claim_events"."dispute_route" is null or length(btrim("tax_claim_events"."dispute_route")) between 1 and 300))
);
--> statement-breakpoint
CREATE TABLE "tax_claims" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"obligation" text NOT NULL,
	"period" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	"draft_id" uuid,
	"idempotency_key" text NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "tax_claims_obligation" CHECK ("tax_claims"."obligation" in ('it1')),
	CONSTRAINT "tax_claims_period" CHECK ("tax_claims"."period" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
	CONSTRAINT "tax_claims_amount" CHECK ("tax_claims"."amount_minor" > 0)
);
--> statement-breakpoint
ALTER TABLE "tax_claim_events" ADD CONSTRAINT "tax_claim_events_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_claim_events" ADD CONSTRAINT "tax_claim_events_claim_id_tax_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "public"."tax_claims"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_claim_events" ADD CONSTRAINT "tax_claim_events_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_claim_events" ADD CONSTRAINT "tax_claim_events_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_claims" ADD CONSTRAINT "tax_claims_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_claims" ADD CONSTRAINT "tax_claims_draft_id_declaration_drafts_id_fk" FOREIGN KEY ("draft_id") REFERENCES "public"."declaration_drafts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_claims" ADD CONSTRAINT "tax_claims_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "tax_claim_events_claim_idx" ON "tax_claim_events" USING btree ("claim_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "tax_claims_idempotency" ON "tax_claims" USING btree ("space_id","idempotency_key");--> statement-breakpoint
-- Hand-written: FR-194 — what the taxpayer reported is kept as they reported it.
CREATE TRIGGER tax_claims_immutable BEFORE UPDATE OR DELETE ON tax_claims FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
CREATE TRIGGER tax_claim_events_immutable BEFORE UPDATE OR DELETE ON tax_claim_events FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
SELECT ufe_audit_attach('tax_claims', '', 'space_id', 'id');
--> statement-breakpoint
SELECT ufe_audit_attach('tax_claim_events', '', 'space_id', 'id');
