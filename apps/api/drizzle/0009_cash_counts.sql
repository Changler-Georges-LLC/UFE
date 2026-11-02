CREATE TABLE "cash_counts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"count_date" date NOT NULL,
	"expected_minor" bigint NOT NULL,
	"counted_minor" bigint NOT NULL,
	"variance_minor" bigint NOT NULL,
	"reason" text,
	"note" text,
	"entry_id" uuid,
	"actor_user_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cash_counts_counted_not_negative" CHECK ("cash_counts"."counted_minor" >= 0),
	CONSTRAINT "cash_counts_variance_is_difference" CHECK ("cash_counts"."variance_minor" = "cash_counts"."counted_minor" - "cash_counts"."expected_minor"),
	CONSTRAINT "cash_counts_entry_iff_variance" CHECK (("cash_counts"."variance_minor" = 0) = ("cash_counts"."entry_id" is null)),
	CONSTRAINT "cash_counts_reason_iff_variance" CHECK (("cash_counts"."variance_minor" = 0) = ("cash_counts"."reason" is null)),
	CONSTRAINT "cash_counts_reason_known" CHECK ("cash_counts"."reason" is null or "cash_counts"."reason" in ('earlier_miscount', 'unrecorded_spending', 'unrecorded_income', 'change_error', 'loss_or_theft', 'other'))
);
--> statement-breakpoint
ALTER TABLE "cash_counts" ADD CONSTRAINT "cash_counts_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cash_counts" ADD CONSTRAINT "cash_counts_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cash_counts" ADD CONSTRAINT "cash_counts_entry_id_journal_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cash_counts" ADD CONSTRAINT "cash_counts_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "cash_counts_idempotency_key" ON "cash_counts" USING btree ("space_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "cash_counts_account_idx" ON "cash_counts" USING btree ("account_id","created_at");--> statement-breakpoint
-- Hand-written: a cash count is history. It is never edited or deleted; a recount is a new count.
CREATE TRIGGER cash_counts_immutable BEFORE UPDATE OR DELETE ON cash_counts
  FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
--> statement-breakpoint
-- Hand-written: every existing chart gains the "cash over/short" account (RCP-18 / RCP-19).
INSERT INTO accounts (space_id, parent_id, code, type, template_key, is_group, currency, visibility, created_at)
SELECT s.id,
       (SELECT p.id FROM accounts p WHERE p.space_id = s.id AND p.template_key = 'group_expense'),
       '5950', 'expense', 'cash_over_short', false, s.functional_currency,
       CASE WHEN s.kind = 'personal' THEN 'private' ELSE 'space' END, now()
FROM spaces s
WHERE NOT EXISTS (SELECT 1 FROM accounts a WHERE a.space_id = s.id AND a.template_key = 'cash_over_short');
