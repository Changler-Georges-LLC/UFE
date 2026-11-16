CREATE TABLE "assistant_interactions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"subject" text NOT NULL,
	"locale" text NOT NULL,
	"evidence_refs" text[] NOT NULL,
	"cited_refs" text[] NOT NULL,
	"request_hash" text NOT NULL,
	"model" text,
	"outcome" text NOT NULL,
	"reason" text,
	"output" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "assistant_interactions_kind_known" CHECK ("assistant_interactions"."kind" in ('explain', 'ask', 'draft')),
	CONSTRAINT "assistant_interactions_outcome_known" CHECK ("assistant_interactions"."outcome" in ('answered', 'withheld', 'refused', 'unavailable')),
	CONSTRAINT "assistant_interactions_request_hash" CHECK ("assistant_interactions"."request_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "assistant_interactions" ADD CONSTRAINT "assistant_interactions_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_interactions" ADD CONSTRAINT "assistant_interactions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "assistant_interactions_space_idx" ON "assistant_interactions" USING btree ("space_id","created_at");--> statement-breakpoint
-- Hand-written: FR-317 — the record of what the assistant was shown and said is kept as written.
CREATE TRIGGER assistant_interactions_immutable BEFORE UPDATE OR DELETE ON assistant_interactions FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
SELECT ufe_audit_attach('assistant_interactions', '', 'space_id', 'id');
