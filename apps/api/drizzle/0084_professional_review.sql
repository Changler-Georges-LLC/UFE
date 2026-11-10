CREATE TABLE "close_preparations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"month" text NOT NULL,
	"prepared_by_user_id" uuid NOT NULL,
	"note" text,
	"can_close" boolean NOT NULL,
	"blockers" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "close_preparations_month_format" CHECK ("close_preparations"."month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
	CONSTRAINT "close_preparations_note_length" CHECK ("close_preparations"."note" is null or length("close_preparations"."note") <= 1000)
);
--> statement-breakpoint
CREATE TABLE "review_comments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"author_user_id" uuid NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "review_comments_body_present" CHECK (length(btrim("review_comments"."body")) between 1 and 2000)
);
--> statement-breakpoint
CREATE TABLE "review_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"target_kind" text NOT NULL,
	"target_id" uuid,
	"month" text,
	"note" text NOT NULL,
	"raised_by_user_id" uuid NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"answer" text,
	"attachment_id" uuid,
	"settled_by_user_id" uuid,
	"settled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "review_items_kind_known" CHECK ("review_items"."kind" in ('flag', 'document_request')),
	CONSTRAINT "review_items_state_known" CHECK ("review_items"."state" in ('open', 'answered', 'withdrawn')),
	CONSTRAINT "review_items_target_known" CHECK ("review_items"."target_kind" in ('month', 'account', 'entry')),
	CONSTRAINT "review_items_target_shape" CHECK (("review_items"."target_kind" = 'month') = ("review_items"."month" is not null and "review_items"."target_id" is null) and ("review_items"."target_kind" = 'month' or "review_items"."target_id" is not null)),
	CONSTRAINT "review_items_month_format" CHECK ("review_items"."month" is null or "review_items"."month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
	CONSTRAINT "review_items_note_present" CHECK (length(btrim("review_items"."note")) between 1 and 1000),
	CONSTRAINT "review_items_settled" CHECK (("review_items"."state" = 'open') = ("review_items"."settled_at" is null) and ("review_items"."state" = 'open') = ("review_items"."settled_by_user_id" is null)),
	CONSTRAINT "review_items_answer_iff_answered" CHECK (("review_items"."state" = 'answered') = ("review_items"."answer" is not null)),
	CONSTRAINT "review_items_attachment_answers_request" CHECK ("review_items"."attachment_id" is null or ("review_items"."kind" = 'document_request' and "review_items"."state" = 'answered'))
);
--> statement-breakpoint
ALTER TABLE "notifications" DROP CONSTRAINT "notifications_kind_known";--> statement-breakpoint
ALTER TABLE "close_preparations" ADD CONSTRAINT "close_preparations_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "close_preparations" ADD CONSTRAINT "close_preparations_prepared_by_user_id_users_id_fk" FOREIGN KEY ("prepared_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_comments" ADD CONSTRAINT "review_comments_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_comments" ADD CONSTRAINT "review_comments_item_id_review_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."review_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_comments" ADD CONSTRAINT "review_comments_author_user_id_users_id_fk" FOREIGN KEY ("author_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_items" ADD CONSTRAINT "review_items_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_items" ADD CONSTRAINT "review_items_raised_by_user_id_users_id_fk" FOREIGN KEY ("raised_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_items" ADD CONSTRAINT "review_items_attachment_id_attachments_id_fk" FOREIGN KEY ("attachment_id") REFERENCES "public"."attachments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "review_items" ADD CONSTRAINT "review_items_settled_by_user_id_users_id_fk" FOREIGN KEY ("settled_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "close_preparations_space_idx" ON "close_preparations" USING btree ("space_id","month","created_at");--> statement-breakpoint
CREATE INDEX "review_comments_item_idx" ON "review_comments" USING btree ("item_id","created_at");--> statement-breakpoint
CREATE INDEX "review_items_space_idx" ON "review_items" USING btree ("space_id","state","created_at");--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_kind_known" CHECK ("notifications"."kind" in ('obligation_due', 'promise_due', 'document_expiring', 'trial_ending', 'charge_failed', 'member_joined', 'policy_renewing', 'review_raised', 'digest'));--> statement-breakpoint
-- Hand-written: comments and prepared closes are kept as written.
CREATE TRIGGER review_comments_immutable BEFORE UPDATE OR DELETE ON review_comments FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
CREATE TRIGGER close_preparations_immutable BEFORE UPDATE OR DELETE ON close_preparations FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
SELECT ufe_audit_attach('review_items', '', 'space_id', 'id');
--> statement-breakpoint
SELECT ufe_audit_attach('review_comments', '', 'space_id', 'item_id');
--> statement-breakpoint
SELECT ufe_audit_attach('close_preparations', '', 'space_id', 'id');
