CREATE TABLE "assistant_drafts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"interaction_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"source_text" text NOT NULL,
	"proposal" jsonb NOT NULL,
	"confidence" text NOT NULL,
	"is_draft" boolean DEFAULT true NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"spend_id" uuid,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "assistant_drafts_kind_known" CHECK ("assistant_drafts"."kind" in ('spend')),
	CONSTRAINT "assistant_drafts_status_known" CHECK ("assistant_drafts"."status" in ('pending', 'converted', 'discarded')),
	CONSTRAINT "assistant_drafts_confidence_known" CHECK ("assistant_drafts"."confidence" in ('high', 'low')),
	CONSTRAINT "assistant_drafts_converted" CHECK (("assistant_drafts"."status" = 'converted') = (not "assistant_drafts"."is_draft") and ("assistant_drafts"."status" = 'converted') = ("assistant_drafts"."spend_id" is not null)),
	CONSTRAINT "assistant_drafts_decided" CHECK (("assistant_drafts"."status" = 'pending') = ("assistant_drafts"."decided_at" is null))
);
--> statement-breakpoint
ALTER TABLE "assistant_drafts" ADD CONSTRAINT "assistant_drafts_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_drafts" ADD CONSTRAINT "assistant_drafts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_drafts" ADD CONSTRAINT "assistant_drafts_interaction_id_assistant_interactions_id_fk" FOREIGN KEY ("interaction_id") REFERENCES "public"."assistant_interactions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_drafts" ADD CONSTRAINT "assistant_drafts_spend_id_spends_id_fk" FOREIGN KEY ("spend_id") REFERENCES "public"."spends"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "assistant_drafts_space_idx" ON "assistant_drafts" USING btree ("space_id","status","created_at");--> statement-breakpoint
-- Hand-written: a decided draft stays as it was decided — recorded or thrown away, it does not change again.
CREATE FUNCTION ufe_assistant_draft_settled() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.status <> 'pending' THEN
    RAISE EXCEPTION 'an assistant draft that was decided does not change' USING ERRCODE = 'UF002';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER assistant_drafts_settled BEFORE UPDATE OR DELETE ON assistant_drafts FOR EACH ROW EXECUTE FUNCTION ufe_assistant_draft_settled();
--> statement-breakpoint
SELECT ufe_audit_attach('assistant_drafts', '', 'space_id', 'id');
