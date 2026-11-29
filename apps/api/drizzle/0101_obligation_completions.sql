CREATE TABLE "obligation_completions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"obligation" text NOT NULL,
	"period" text NOT NULL,
	"completed_on" date NOT NULL,
	"note" text,
	"actor_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "obligation_completions_obligation" CHECK ("obligation_completions"."obligation" in ('ir3', 'f606', 'f607', 'it1', 'ir1', 'ir2')),
	CONSTRAINT "obligation_completions_note" CHECK ("obligation_completions"."note" is null or length(btrim("obligation_completions"."note")) between 1 and 200)
);
--> statement-breakpoint
ALTER TABLE "obligation_completions" ADD CONSTRAINT "obligation_completions_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "obligation_completions" ADD CONSTRAINT "obligation_completions_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "obligation_completions_once" ON "obligation_completions" USING btree ("space_id","obligation","period");--> statement-breakpoint
-- Hand-written: FR-188 — the taxpayer's report is kept as they made it.
CREATE TRIGGER obligation_completions_immutable BEFORE UPDATE OR DELETE ON obligation_completions FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
SELECT ufe_audit_attach('obligation_completions', '', 'space_id', 'id');
