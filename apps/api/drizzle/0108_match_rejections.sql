CREATE TABLE "statement_match_rejections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"counterparty" text NOT NULL,
	"entry_id" uuid NOT NULL,
	"line_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "statement_match_rejections_kind" CHECK ("statement_match_rejections"."kind" in ('rejected', 'undone')),
	CONSTRAINT "statement_match_rejections_counterparty" CHECK (length("statement_match_rejections"."counterparty") between 1 and 200)
);
--> statement-breakpoint
ALTER TABLE "statement_match_rejections" ADD CONSTRAINT "statement_match_rejections_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statement_match_rejections" ADD CONSTRAINT "statement_match_rejections_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statement_match_rejections" ADD CONSTRAINT "statement_match_rejections_entry_id_journal_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statement_match_rejections" ADD CONSTRAINT "statement_match_rejections_line_id_statement_lines_id_fk" FOREIGN KEY ("line_id") REFERENCES "public"."statement_lines"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statement_match_rejections" ADD CONSTRAINT "statement_match_rejections_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "statement_match_rejections_once" ON "statement_match_rejections" USING btree ("account_id","counterparty","entry_id");--> statement-breakpoint
-- Hand-written: FR-248 — what the owner said about a match is kept as said.
CREATE TRIGGER statement_match_rejections_immutable BEFORE UPDATE OR DELETE ON statement_match_rejections FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
SELECT ufe_audit_attach('statement_match_rejections', '', 'space_id', 'id');
