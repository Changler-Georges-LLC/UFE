CREATE TABLE "informal_agreements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"direction" text NOT NULL,
	"counterparty" text NOT NULL,
	"account_id" uuid NOT NULL,
	"amount_minor" bigint NOT NULL,
	"started_on" date NOT NULL,
	"promised_on" date NOT NULL,
	"promise_changes" integer DEFAULT 0 NOT NULL,
	"note" text,
	"actor_user_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "informal_agreements_direction_known" CHECK ("informal_agreements"."direction" in ('i_owe', 'owed_to_me')),
	CONSTRAINT "informal_agreements_counterparty_present" CHECK (length(btrim("informal_agreements"."counterparty")) > 0),
	CONSTRAINT "informal_agreements_amount_positive" CHECK ("informal_agreements"."amount_minor" > 0),
	CONSTRAINT "informal_agreements_promise_after_start" CHECK ("informal_agreements"."promised_on" >= "informal_agreements"."started_on")
);
--> statement-breakpoint
CREATE TABLE "informal_settlements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"agreement_id" uuid NOT NULL,
	"settled_on" date NOT NULL,
	"money_account_id" uuid NOT NULL,
	"amount_minor" bigint NOT NULL,
	"entry_id" uuid NOT NULL,
	"actor_user_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "informal_settlements_amount_positive" CHECK ("informal_settlements"."amount_minor" > 0)
);
--> statement-breakpoint
ALTER TABLE "informal_agreements" ADD CONSTRAINT "informal_agreements_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "informal_agreements" ADD CONSTRAINT "informal_agreements_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "informal_agreements" ADD CONSTRAINT "informal_agreements_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "informal_settlements" ADD CONSTRAINT "informal_settlements_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "informal_settlements" ADD CONSTRAINT "informal_settlements_agreement_id_informal_agreements_id_fk" FOREIGN KEY ("agreement_id") REFERENCES "public"."informal_agreements"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "informal_settlements" ADD CONSTRAINT "informal_settlements_money_account_id_accounts_id_fk" FOREIGN KEY ("money_account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "informal_settlements" ADD CONSTRAINT "informal_settlements_entry_id_journal_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "informal_settlements" ADD CONSTRAINT "informal_settlements_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "informal_agreements_idempotency_key" ON "informal_agreements" USING btree ("space_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "informal_agreements_account" ON "informal_agreements" USING btree ("account_id");--> statement-breakpoint
CREATE UNIQUE INDEX "informal_settlements_idempotency_key" ON "informal_settlements" USING btree ("space_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "informal_settlements_entry" ON "informal_settlements" USING btree ("entry_id");--> statement-breakpoint
CREATE INDEX "informal_settlements_agreement_idx" ON "informal_settlements" USING btree ("agreement_id");--> statement-breakpoint
-- Hand-written: a settlement is history; a wrong one is corrected by reversing its entry.
CREATE TRIGGER informal_settlements_immutable BEFORE UPDATE OR DELETE ON informal_settlements
  FOR EACH ROW EXECUTE FUNCTION ufe_refuse_ledger_change();
